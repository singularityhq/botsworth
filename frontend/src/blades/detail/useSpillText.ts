/**
 * CONTRACT — T1158 on-demand paging of a spilled tool output through `GET /api/source?part=spill`.
 * GUARANTEES: nothing is fetched before `start`; chunks are read in order by the locator's real byte length, accumulated into lines, and
 *   published as progress; `done` exposes the complete lines; `cancel`, unmount and a changed session or pointer abort the in-flight request.
 * EXPECTS: an output source whose text is a persisted-output wrapper, and a spill reader bounded to 1 MiB per response.
 * FAILURE BEHAVIOR: a 404 `source_missing` becomes `missing`; a network or API failure becomes `error` with a message and `retry`;
 *   an abort leaves `idle` without publishing partial text. Unexpected errors rethrow at render.
 * DOES NOT: put full output in a shared cache, fetch a tail, or keep partial text after cancel.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { client } from '../../api/client'
import { ApiError, isAbort, NetError } from '../../api/errors'
import { parseLocator } from './spill'

export const SPILL_CHUNK_BYTES = 1_048_576

export type SpillStatus = 'idle' | 'loading' | 'done' | 'missing' | 'error'

export interface SpillProgress {
  status: SpillStatus
  loadedBytes: number
  totalBytes: number
  lines: string[]
  message: string | null
}

export interface SpillState extends SpillProgress {
  start: () => void
  cancel: () => void
  retry: () => void
}

const IDLE: SpillProgress = { status: 'idle', loadedBytes: 0, totalBytes: 0, lines: [], message: null }

async function loadSpill(src: string, signal: AbortSignal, publish: (p: SpillProgress) => void): Promise<void> {
  const lines: string[] = []
  let carry = ''
  let offset = 0
  let totalBytes = 0
  while (!signal.aborted) {
    const res = await client.source(src, { part: 'spill', offset, limit: SPILL_CHUNK_BYTES }, signal)
    if (signal.aborted) return
    totalBytes = res.total_bytes
    const { length } = parseLocator(res.locator)
    if (length < 0 || (length === 0 && totalBytes > 0) || offset + length > totalBytes) {
      throw new Error(`spill locator does not fit in ${totalBytes} bytes: ${res.locator}`)
    }
    const parts = (carry + res.text).split('\n')
    const last = parts.length - 1
    carry = parts[last]
    parts.length = last
    for (const line of parts) lines.push(line)
    offset += length
    publish({ status: 'loading', loadedBytes: offset, totalBytes, lines, message: null })
    if (offset >= totalBytes) break
    // Promise.withResolvers needs ES2024; this frontend compiles against ES2023.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  if (signal.aborted) return
  if (carry !== '') lines.push(carry)
  publish({ status: 'done', loadedBytes: offset, totalBytes, lines, message: null })
}

/** The progress and controls of one row's spill. The full text lives only in this hook's state. */
export function useSpillText(session: string, src: string | null): SpillState {
  const [progress, setProgress] = useState<SpillProgress>(IDLE)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => {
    controller.current?.abort()
    controller.current = null
    setProgress(IDLE)
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [session, src])

  const start = useCallback(() => {
    if (src === null || controller.current !== null) return
    const ctrl = new AbortController()
    controller.current = ctrl
    setProgress({ ...IDLE, status: 'loading' })
    void (async () => {
      try {
        await loadSpill(src, ctrl.signal, (p) => {
          if (!ctrl.signal.aborted) setProgress(p)
        })
        if (controller.current === ctrl) controller.current = null
      } catch (e) {
        if (ctrl.signal.aborted || isAbort(e)) return
        if (controller.current === ctrl) controller.current = null
        if (e instanceof ApiError && e.code === 'source_missing') {
          setProgress({ ...IDLE, status: 'missing' })
        } else if (e instanceof ApiError || e instanceof NetError) {
          setProgress({ ...IDLE, status: 'error', message: e.message })
        } else {
          setProgress(() => {
            throw e
          })
        }
      }
    })()
  }, [src])

  const cancel = useCallback(() => {
    controller.current?.abort()
    controller.current = null
    setProgress(IDLE)
  }, [])

  const retry = useCallback(() => {
    cancel()
    start()
  }, [cancel, start])

  return { ...progress, start, cancel, retry }
}
