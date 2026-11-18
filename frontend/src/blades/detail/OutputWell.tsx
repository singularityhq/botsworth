import { Fragment, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Icon } from '../../ui/Icon'
import { countLines, fmtBytes, outputView, utf8Bytes, windowItems } from './detail.logic'
import { ClampedLine, PagedLines } from './PagedLines'
import { displayItems, outputRows } from './outputRows'
import type { DisplayItem } from './outputRows'
import { parseSpill } from './spill'
import { SPILL_CHUNK_BYTES, useSpillText } from './useSpillText'

const KEY_COLUMN_MAX_CH = 28
const ACTION = 'h-7 rounded-chip px-2 text-struct hover:bg-l3'

interface OutputWellProps {
  text: string
  tail: string | null
  session?: string
  src?: string
  /** The size and line count of the text as displayed, for the Output header; null when the stored size and a raw line count are right. */
  onMeta?: (meta: OutputMeta | null) => void
}

export interface OutputMeta {
  size: string | null
  lines: number
}

/**
 * T1158: the Output header's count and size for a source before any spill is loaded — the same rule the well
 * draws (a decoded key/value view counts its items, a spill preview counts its own lines). Null when the well has
 * no line count of its own (a tailed output: the header keeps the stored size alone).
 */
export function outputMetaOf(text: string, tail: string | null): OutputMeta | null {
  if (tail !== null) return null
  const spill = parseSpill(text)
  if (spill !== null) return { size: fmtBytes(utf8Bytes(spill.preview)), lines: countLines(spill.preview) }
  const rows = outputRows(text)
  return { size: null, lines: rows === null ? countLines(text) : displayItems(rows).length }
}

/**
 * DET-24: a tool's output in an l2 mono well. JSON objects and arrays read as flattened key/value rows; other text stays raw.
 * The first 20 display lines, a clickable divider "… N more lines" that opens the rest in place, then the last 5. A short row is one
 * display line; a long row is its key line plus one line per value line. 25 lines or fewer show whole. Empty output reads "Empty" (ink3).
 * DET-65: with `tail`, the middle is not loaded, the divider is inert and the output keeps its raw view.
 * T1158: a persisted-output wrapper or a structured tool-result object shows a preview until "Load full output"; the full text is paged,
 *   or is a key/value view when it is at most 1 MiB of JSON. Values and paged lines over 5000 characters are cut with an ink3 suffix.
 */
export function OutputWell({ text, tail, session, src, onMeta }: OutputWellProps) {
  const [open, setOpen] = useState(false)
  const [back, setBack] = useState(false)
  const spill = useMemo(() => (tail === null ? parseSpill(text) : null), [text, tail])
  const loaded = useSpillText(session ?? '', spill === null ? null : (src ?? null))
  const isFull = spill !== null && loaded.status === 'done' && !back
  // A structured result's preview is already decoded text; parsing it would invent rows that are not the output.
  const jsonShape = spill !== null && spill.previewBytes !== null
  // Only a full output of at most 1 MiB is joined back into one text (for the key/value view); a larger one stays as lines and is paged.
  const fullText = useMemo(
    () => (isFull && loaded.totalBytes <= SPILL_CHUNK_BYTES ? loaded.lines.join('\n') : null),
    [isFull, loaded.totalBytes, loaded.lines],
  )
  const fullRows = useMemo(() => (fullText === null ? null : outputRows(fullText)), [fullText])
  const paged = isFull && fullRows === null
  const shown = fullText ?? (spill === null ? text : spill.preview)
  const rows = useMemo(
    () => (tail !== null ? null : isFull ? fullRows : jsonShape ? null : outputRows(shown)),
    [tail, isFull, fullRows, jsonShape, shown],
  )
  const json = useMemo(() => {
    if (rows === null) return null
    const items = displayItems(rows)
    return { items, ...windowItems(items) }
  }, [rows])
  const raw = useMemo(() => outputView(paged ? '' : shown, tail), [paged, shown, tail])
  const hidden = json === null ? raw.hidden : json.hidden
  const partial = json === null && raw.partial
  const keyCh = json === null ? 0 : Math.min(KEY_COLUMN_MAX_CH, json.items.reduce((n, item) => (item.kind === 'kv' ? Math.max(n, item.key.length) : n), 0))
  const gridStyle = { gridTemplateColumns: `${keyCh}ch minmax(0, 1fr)` }
  // T1158: the header counts what the well shows, not the raw JSON text, which is one line.
  const metaLines = paged ? loaded.lines.length : json !== null ? json.items.length : null
  const metaSize = isFull ? fmtBytes(loaded.totalBytes) : spill !== null ? fmtBytes(utf8Bytes(spill.preview)) : null
  const metaPreview = spill !== null && !isFull ? countLines(spill.preview) : null
  const metaCount = metaLines ?? metaPreview
  useEffect(() => {
    onMeta?.(metaCount === null ? null : { size: metaSize, lines: metaCount })
  }, [onMeta, metaCount, metaSize])
  const totalLabel = loaded.totalBytes > 0 ? fmtBytes(loaded.totalBytes) : (spill?.sizeLabel ?? '')
  const empty = !paged && (json === null ? raw.head.length === 0 && raw.tail.length === 0 : json.items.length === 0)

  const bar = spill === null ? null : (
    <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-ink3">
      {loaded.status === 'loading' ? (
        <>
          <span>Loading full output · {fmtBytes(loaded.loadedBytes)} of {totalLabel}</span>
          <button type="button" onClick={loaded.cancel} className={ACTION}>Cancel</button>
        </>
      ) : isFull ? (
        <>
          <span>
            Full output · {fmtBytes(loaded.totalBytes)}
            {spill.recordedBytes !== null && loaded.totalBytes < spill.recordedBytes
              ? ` · the file is smaller than the ${fmtBytes(spill.recordedBytes)} Claude recorded`
              : ''}
          </span>
          <button type="button" onClick={() => setBack(true)} className={ACTION}>Back to preview</button>
        </>
      ) : (
        <>
          <span>Preview · {spill.previewBytes === null ? 'first 2 KB' : fmtBytes(spill.previewBytes)} of {totalLabel}</span>
          {loaded.status === 'missing' ? null : loaded.status === 'error' ? (
            <>
              <span className="text-error">{loaded.message}</span>
              <button type="button" onClick={loaded.retry} className={ACTION}>Retry</button>
            </>
          ) : (
            <button type="button" onClick={() => { setBack(false); loaded.start() }} className={ACTION}>
              Load full output
            </button>
          )}
        </>
      )}
    </div>
  )
  const missing = spill !== null && loaded.status === 'missing' ? <div className="mb-1 text-ink3">Full output is no longer on disk</div> : null

  const rawLines = (ls: readonly string[]) => (ls.length === 0 ? null : <div>{ls.join('\n')}</div>)
  const renderItem = (item: DisplayItem): ReactNode => {
    if (item.kind === 'kv') {
      return (
        <div className="grid gap-x-3" style={gridStyle}>
          <span className="text-ink3 [overflow-wrap:anywhere]">{item.key}</span>
          <span className="min-w-0"><ClampedLine text={item.value} /></span>
        </div>
      )
    }
    if (item.kind === 'key') return <div className="text-ink3">{item.key}</div>
    return <div>{item.text === '' ? ' ' : <ClampedLine text={item.text} />}</div>
  }
  const jsonItems = (ls: readonly DisplayItem[]): ReactNode => ls.map((item, i) => <Fragment key={i}>{renderItem(item)}</Fragment>)

  return (
    <div className="max-h-[480px] overflow-auto rounded-card bg-l2 px-3 py-2.5">
      {bar}
      {missing}
      {empty ? <div className="text-ink3">Empty</div> : null}
      {paged ? (
        <PagedLines key={src ?? ''} lines={loaded.lines} />
      ) : empty ? null : (
        <>
          <div className="fig whitespace-pre-wrap text-ink1 [overflow-wrap:anywhere]" data-testid="output-lines">
            {json === null ? rawLines(raw.head) : jsonItems(json.head)}
            {open ? (json === null ? rawLines(raw.middle) : jsonItems(json.middle)) : null}
          </div>
          {partial ? (
            <div className="my-1 text-ink3" aria-label="Lines not loaded">
              …
            </div>
          ) : hidden > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="my-1 flex h-7 w-full items-center gap-1 rounded-chip text-struct hover:bg-l3"
            >
              <Icon name="chevron-right" tone="struct" className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
              {open ? `Hide ${hidden} lines` : `… ${hidden} more lines`}
            </button>
          ) : null}
          <div className="fig whitespace-pre-wrap text-ink1 [overflow-wrap:anywhere]">{json === null ? rawLines(raw.tail) : jsonItems(json.tail)}</div>
        </>
      )}
    </div>
  )
}
