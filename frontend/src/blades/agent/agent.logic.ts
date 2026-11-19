import type { AgentRow, AnyRow } from '../../api/types'
import type { UrlState } from '../../state/url'
import { rowEnd, rowStart } from '../turn/rowList.logic'

/**
 * The agent blade's rules (AGT-1 to AGT-3): which row is selected, which page comes next, which nav call a row makes and what the header
 * sums when the parent agent row is not available. Pure: URL state and wire rows in, descriptors out.
 */

export type AgentNav =
  | { nav: 'openAgent'; from: number; engagement: string }
  | { nav: 'openFromAgent'; index: number; patch: { step: string; detail: true } }

/** AGT-1: an agent row opens another agent blade; every other row opens the detail blade over this blade. */
export function rowNav(row: AnyRow, index: number): AgentNav {
  if (row.type === 'agent') {
    const engagement = row.runs[0]?.engagement
    if (engagement === undefined) throw new Error(`agent row ${row.id} has no run`)
    return { nav: 'openAgent', from: index, engagement }
  }
  return { nav: 'openFromAgent', index, patch: { step: row.id, detail: true } }
}

/** AGT-2 (turn blade): an agent row opens the first agent blade, with the agent row as its step. */
export function turnAgentNav(row: AnyRow | undefined): { from: null; engagement: string; patch: { step: string } } | null {
  if (row?.type !== 'agent') return null
  const engagement = row.runs[0]?.engagement
  if (engagement === undefined) throw new Error(`agent row ${row.id} has no run`)
  return { from: null, engagement, patch: { step: row.id } }
}

/** T1161 (AGT-1, SES-9): the agent row of an engagement among the turn's rows, matching any run of it; null when no such row is loaded. */
export function agentRowForEngagement(rows: readonly AnyRow[], engagement: string | null | undefined): AnyRow | null {
  if (engagement === null || engagement === undefined) return null
  return rows.find((r) => r.type === 'agent' && r.runs.some((run) => run.engagement === engagement)) ?? null // FALLBACK-OK: SES-9 (the opened agent's row is not among the turn's loaded rows: nothing to highlight, the turn's first-row rule takes over)
}

/** AGT-1: the next agent in `ag` selects its agent row; otherwise, with the detail open, `step` selects its row. */
export function selectedRowId(
  rows: readonly AnyRow[],
  url: Pick<UrlState, 'ag' | 'step' | 'detail'>,
  index: number,
): string | null {
  const next = url.ag[index + 1]
  if (next !== undefined) {
    const agent = rows.find((r) => r.type === 'agent' && r.runs[0]?.engagement === next)
    if (agent) return agent.id
  }
  if (url.detail && url.step !== null && rows.some((r) => r.id === url.step)) return url.step
  return null
}

/** AGT-1: one "Show N more" fold after the first page, and the offset of the next API-32 page. */
export interface Paging {
  total: number
  loaded: number
  more: number
  hasMore: boolean
  nextOffset: number
}

export function paging(loaded: number, total: number): Paging {
  if (!Number.isInteger(loaded) || loaded < 0 || !Number.isInteger(total) || total < 0) throw new Error('paging needs non-negative integer counts')
  const more = Math.max(0, total - loaded)
  return { total, loaded, more, hasMore: more > 0, nextOffset: loaded }
}

/** AGT-1: `j`/`k` inside the loaded rows, stopping at the ends. */
export function moveCursor(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null
  const at = current === null ? -1 : ids.indexOf(current)
  const from = at === -1 ? (delta === 1 ? -1 : ids.length) : at
  return ids[Math.min(ids.length - 1, Math.max(0, from + delta))] ?? null
}

/** AGT-1: one link per run of a multi-run agent row, replacing `ag[index]` in place. */
export interface RunLink {
  engagement: string
  label: string
  current: boolean
}

export function runLinks(row: AgentRow | undefined, engagement: string | undefined): RunLink[] {
  if (row === undefined || row.runs.length < 2) return []
  return row.runs.map((r, i) => ({ engagement: r.engagement, label: String(i + 1), current: r.engagement === engagement }))
}

/** AGT-1: fallback header figures when no parent agent row is available; loaded rows only, with the row count shown in the header. */
export interface Stats {
  cost: number | null
  calls: number
  tools: number
  tokens: number | null
  runMs: number | null
  rows: number
}

export function statsFromRows(rows: readonly AnyRow[]): Stats {
  let cost: number | null = null
  let tokens: number | null = null
  let calls = 0
  let tools = 0
  let first: number | null = null
  let last: number | null = null
  for (const r of rows) {
    if (r.type === 'call' || r.type === 'agent') {
      const value = r.cost_usd
      if (value !== null) cost = (cost ?? 0) + value
      const tok = r.type === 'call' ? r.tok.total : r.tok_total
      if (tok !== null) tokens = (tokens ?? 0) + tok
    }
    if (r.type === 'call') calls += 1
    if (r.type === 'tool') tools += 1
    const start = rowStart(r)
    if (start !== null && (first === null || start < first)) first = start
    const end = rowEnd(r)
    if (end !== null && (last === null || end > last)) last = end
  }
  return { cost, calls, tools, tokens, runMs: first !== null && last !== null ? Math.max(0, last - first) : null, rows: rows.length }
}
