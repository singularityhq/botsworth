import { Fragment, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Icon } from '../../ui/Icon'
import { outputView, windowItems } from './detail.logic'
import { displayItems, outputRows } from './outputRows'
import type { DisplayItem } from './outputRows'

const KEY_COLUMN_MAX_CH = 28

/**
 * DET-24: a tool's output in an l2 mono well. JSON objects and arrays read as flattened key/value rows; other text stays raw.
 * The first 20 display lines, a clickable divider "… N more lines" that opens the rest in place, then the last 5. A short row is one
 * display line; a long row is its key line plus one line per value line. 25 lines or fewer show whole. Empty output reads "Empty" (ink3).
 * DET-65: for an output too large to fetch whole, `tail` holds its separately fetched end. The lines between are not loaded, so the divider is
 * not a button and the output keeps its raw view.
 */
export function OutputWell({ text, tail }: { text: string; tail: string | null }) {
  const [open, setOpen] = useState(false)
  const rows = useMemo(() => (tail === null ? outputRows(text) : null), [text, tail])
  const json = useMemo(() => {
    if (rows === null) return null
    const items = displayItems(rows)
    return { items, ...windowItems(items) }
  }, [rows])
  const raw = useMemo(() => outputView(text, tail), [text, tail])
  const hidden = json === null ? raw.hidden : json.hidden
  const partial = json === null && raw.partial
  const keyCh = json === null ? 0 : Math.min(KEY_COLUMN_MAX_CH, json.items.reduce((n, item) => (item.kind === 'kv' ? Math.max(n, item.key.length) : n), 0))
  const gridStyle = { gridTemplateColumns: `${keyCh}ch minmax(0, 1fr)` }

  if (json === null ? raw.head.length === 0 && raw.tail.length === 0 : json.items.length === 0) {
    return <div className="rounded-card bg-l2 px-3 py-2.5 text-ink3">Empty</div>
  }

  const rawLines = (ls: readonly string[]) => (ls.length === 0 ? null : <div>{ls.join('\n')}</div>)
  const renderItem = (item: DisplayItem): ReactNode => {
    if (item.kind === 'kv') {
      return (
        <div className="grid gap-x-3" style={gridStyle}>
          <span className="text-ink3 [overflow-wrap:anywhere]">{item.key}</span>
          <span className="min-w-0">{item.value}</span>
        </div>
      )
    }
    if (item.kind === 'key') return <div className="text-ink3">{item.key}</div>
    return <div>{item.text === '' ? ' ' : item.text}</div>
  }
  const jsonItems = (ls: readonly DisplayItem[]): ReactNode => ls.map((item, i) => <Fragment key={i}>{renderItem(item)}</Fragment>)

  return (
    <div className="max-h-[480px] overflow-auto rounded-card bg-l2 px-3 py-2.5">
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
    </div>
  )
}
