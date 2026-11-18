/**
 * CONTRACT — T1158 paged raw view of a full spilled output.
 * GUARANTEES: only 500 lines are in the DOM; the header gives the inclusive range and total; First, Previous, Next and Last move pages and
 *   stop at the ends; a line over 5000 characters is cut with an ink3 suffix naming the omitted count.
 * EXPECTS: the complete lines assembled by `useSpillText`, with a new key when a different spill is shown.
 * FAILURE BEHAVIOR: a page beyond the last line is clamped when the line count shrinks.
 * DOES NOT: copy or re-split the full text, or colour anything outside theme tokens.
 */

import { useState } from 'react'

export const PAGE_LINES = 500
export const MAX_LINE_CHARS = 5000

const num = (n: number) => n.toLocaleString('en-US')

export function ClampedLine({ text }: { text: string }) {
  if (text.length <= MAX_LINE_CHARS) return <>{text}</>
  return (
    <>
      {text.slice(0, MAX_LINE_CHARS)}
      <span className="text-ink3"> … {num(text.length - MAX_LINE_CHARS)} more characters</span>
    </>
  )
}

function Nav({ label, onClick, disabled }: { label: string; onClick: () => void; disabled: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="h-7 rounded-chip px-2 text-struct hover:bg-l3 disabled:cursor-default disabled:text-ink3">
      {label}
    </button>
  )
}

export function PagedLines({ lines }: { lines: readonly string[] }) {
  const [page, setPage] = useState(0)
  const last = Math.max(0, Math.ceil(lines.length / PAGE_LINES) - 1)
  const current = Math.min(page, last)
  const from = current * PAGE_LINES
  const shown = lines.slice(from, from + PAGE_LINES)
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-ink3">
        <span>
          Lines {num(lines.length === 0 ? 0 : from + 1)}–{num(from + shown.length)} of {num(lines.length)}
        </span>
        <Nav label="First" onClick={() => setPage(0)} disabled={current === 0} />
        <Nav label="Previous" onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0} />
        <Nav label="Next" onClick={() => setPage(Math.min(last, current + 1))} disabled={current === last} />
        <Nav label="Last" onClick={() => setPage(last)} disabled={current === last} />
      </div>
      <div className="fig whitespace-pre-wrap text-ink1 [overflow-wrap:anywhere]" data-testid="output-lines">
        {shown.map((line, i) => (
          <div key={from + i}>
            <ClampedLine text={line} />
          </div>
        ))}
      </div>
    </div>
  )
}
