// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixtures } from '../../api/__fixtures__'
import type { SourceResponse } from '../../api/types'
import { SPILL_CHUNK_BYTES, useSpillText } from './useSpillText'

const FRESH = fixtures.source.freshness as SourceResponse['freshness']
const enc = new TextEncoder()
const dec = new TextDecoder()
/** Promise.withResolvers is ES2024; the frontend compiles against ES2023. */
function gate() {
  let release!: () => void
  const promise = new Promise<void>((r) => {
    release = r
  })
  return { promise, release }
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Seen {
  part: string
  offset: number
  limit: number
  signal: AbortSignal | null | undefined
}

interface SpillServer {
  gates?: Promise<void>[]
  onCall?: (n: number) => Response | undefined
}

/** Byte-range server with the same UTF-8-aligned locator contract as `part=spill`. */
function serveSpill(text: string, o: SpillServer = {}) {
  const bytes = enc.encode(text)
  const seen: Seen[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x')
      const offset = Number(u.searchParams.get('offset'))
      const limit = Number(u.searchParams.get('limit'))
      seen.push({ part: u.searchParams.get('part')!, offset, limit, signal: init?.signal })
      const override = o.onCall?.(seen.length)
      if (override !== undefined) return override
      if (o.gates?.[seen.length - 1] !== undefined) await o.gates[seen.length - 1]
      let end = Math.min(offset + limit, bytes.length)
      while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1
      const body: SourceResponse = {
        freshness: FRESH,
        text: dec.decode(bytes.subarray(offset, end)),
        total_bytes: bytes.length,
        drift: false,
        file: 'f',
        locator: `B${offset}+${end - offset}`,
        block: null,
      }
      return reply(200, body)
    }),
  )
  return { seen, bytes }
}

beforeEach(() => vi.unstubAllGlobals())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useSpillText', () => {
  it('fetches only on start, in 1 MiB chunks, and assembles lines across a multibyte split', async () => {
    const text = 'a'.repeat(SPILL_CHUNK_BYTES - 1) + '€' + 'b'.repeat(SPILL_CHUNK_BYTES) + '\nlast line'
    const gates = [gate(), gate(), gate()]
    gates[0].release()
    const { seen, bytes } = serveSpill(text, { gates: gates.map((g) => g.promise) })
    const { result } = renderHook(() => useSpillText('session', 'src://out'))

    expect(seen).toHaveLength(0)
    act(() => result.current.start())
    await waitFor(() => expect(result.current.loadedBytes).toBe(SPILL_CHUNK_BYTES - 1))
    gates[1].release()
    await waitFor(() => expect(result.current.loadedBytes).toBe(2 * SPILL_CHUNK_BYTES - 1))
    gates[2].release()
    await waitFor(() => expect(result.current.status).toBe('done'))

    expect(seen.map((s) => s.offset)).toEqual([0, SPILL_CHUNK_BYTES - 1, 2 * SPILL_CHUNK_BYTES - 1])
    expect(seen.every((s) => s.part === 'spill' && s.limit === SPILL_CHUNK_BYTES)).toBe(true)
    expect(result.current.totalBytes).toBe(bytes.length)
    expect(result.current.loadedBytes).toBe(bytes.length)
    expect(result.current.lines.join('\n')).toBe(text)
  })

  it('cancel aborts the request and discards the load', async () => {
    const first = gate()
    const { seen } = serveSpill('line one\nline two', { gates: [first.promise] })
    const { result } = renderHook(() => useSpillText('session', 'src://out'))
    act(() => result.current.start())
    await waitFor(() => expect(seen).toHaveLength(1))

    act(() => result.current.cancel())
    expect(seen[0].signal?.aborted).toBe(true)
    expect(result.current.status).toBe('idle')
    expect(result.current.lines).toEqual([])
    first.release()
    await act(async () => await Promise.resolve())
    expect(seen).toHaveLength(1)
  })

  it('unmount aborts an in-flight request', async () => {
    const first = gate()
    const { seen } = serveSpill('text', { gates: [first.promise] })
    const { result, unmount } = renderHook(() => useSpillText('session', 'src://out'))
    act(() => result.current.start())
    await waitFor(() => expect(seen).toHaveLength(1))
    unmount()
    expect(seen[0].signal?.aborted).toBe(true)
    first.release()
  })

  it('a 404 source_missing becomes missing', async () => {
    serveSpill('', { onCall: () => reply(404, { error: 'gone', code: 'source_missing' }) })
    const { result } = renderHook(() => useSpillText('session', 'src://out'))
    act(() => result.current.start())
    await waitFor(() => expect(result.current.status).toBe('missing'))
  })

  it('an API failure becomes an error that retry repeats', async () => {
    const { result } = renderHook(() => useSpillText('session', 'src://out'))
    serveSpill('full text\nsecond line', { onCall: (n) => (n === 1 ? reply(500, { error: 'boom', code: 'internal' }) : undefined) })
    act(() => result.current.start())
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.message).toBe('boom')
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(result.current.lines).toEqual(['full text', 'second line'])
  })
})
