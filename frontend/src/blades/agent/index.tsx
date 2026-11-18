import { useCallback, useEffect, useMemo, useState } from 'react'
import { client, urls } from '../../api/client'
import type { AgentRowPage, AnyRow, SessionDetail } from '../../api/types'
import { useApi } from '../../api/useApi'
import { fmt } from '../../lib/format'
import { agentBladeKey } from '../../shell/blades'
import { useCrumb } from '../../shell/crumbs'
import { useBladeKeys, useEscape } from '../../shell/keys'
import { useNav } from '../../state/nav'
import { useUrlState } from '../../state/url'
import { useBrowserZone } from '../../state/zone'
import { ErrorCard } from '../../ui/ErrorCard'
import { Duration, Money, Tokens } from '../../ui/figures'
import { SkeletonRows } from '../../ui/Skeleton'
import type { PageState } from '../turn/agentPages'
import { ShowMore } from '../turn/AgentBand'
import { AgentRowView } from '../turn/AgentRow'
import { CallRowView } from '../turn/CallRow'
import { useTurnCursorApi } from '../turn/cursorBridge'
import { GapRowTurn } from '../turn/GapRowTurn'
import { activeMeasure, costScaleOf, type Item, BAND_PAGE, buildNodes } from '../turn/rowList.logic'
import { CompactionRowView } from '../turn/CompactionRow'
import { toolNamesOfCalls } from '../turn/rowName'
import type { RowEnv } from '../turn/rowKit'
import type { ScrollRequest } from '../turn/RowList'
import { CompactList } from '../turn/TurnCompact'
import { ledgerGrid, maxByMeasure, ROW_H } from '../turn/turn.logic'
import { ToolRowView } from '../turn/ToolRow'
import { moveCursor, paging, rowNav, runLinks, selectedRowId, statsFromRows } from './agent.logic'

/**
 * The agent blade (AGT-1): one engagement, stacked after the turn and before the detail. Its rows are the engagement's API-32
 * pages, drawn with the turn ledger's row views in As-it-ran order, with no inline bands and no quiet folds.
 */
export function AgentBlade({ width, compact, index }: { width: number; compact: boolean; index: number }) {
  const url = useUrlState()
  const engagement = url.ag[index]
  if (engagement === undefined) throw new Error(`agent blade ${index} is not in ag`)
  const session = url.s
  if (session === null) throw new Error(`agent blade ${index} has no session in the URL`)
  // A change of run through the header links shows a different engagement in the same blade.
  return <AgentBody key={engagement} width={width} compact={compact} index={index} engagement={engagement} session={session} />
}

/** One API-32 page, fetched through `useApi` so it is cached, shared and aborted with the blade (AGT-1). */
function RowsLoader({ engagement, offset, onState }: { engagement: string; offset: number; onState: (offset: number, s: PageState) => void }) {
  const q = useApi<AgentRowPage>(urls.agentRows(engagement, { offset, limit: BAND_PAGE }), (signal) =>
    client.agentRows(engagement, { offset, limit: BAND_PAGE }, signal),
  )
  const status: PageState['status'] = q.error ? 'error' : q.data ? 'ready' : 'loading'
  useEffect(() => {
    onState(offset, {
      status,
      rows: q.data?.rows ?? [], // FALLBACK-OK: AGT-1 (no rows until the page arrives; the blade shows skeletons)
      total: q.data?.total ?? 0, // FALLBACK-OK: AGT-1 (same: no "Show more" until the total arrives)
      message: q.error?.message ?? null, // FALLBACK-OK: SYS-56 (no server message: the card's title stands alone)
      retry: q.retry,
    })
  }, [offset, status, q.data, q.error, q.retry, onState])
  return null
}

const NO_AGENTS: ReadonlySet<string> = new Set()

function AgentBody({ width, compact, index, engagement, session }: { width: number; compact: boolean; index: number; engagement: string; session: string }) {
  const url = useUrlState()
  const nav = useNav()
  const tz = useBrowserZone()
  const key = agentBladeKey(index)
  // F2-2: the session blade's own request (same URL, so the client cache serves it); a deep link has no turn row to name the agent.
  const agents = useApi<SessionDetail>(urls.sessionDetail(session), (signal) => client.sessionDetail(session, signal))

  const opened = useTurnCursorApi()?.nodes.find((n) => n.row.type === 'agent' && n.row.runs[0]?.engagement === engagement) // FALLBACK-OK: AGT-1 (a deep link has no parent row in the turn, so the header sums the loaded rows)
  const parentRow = opened?.row.type === 'agent' ? opened.row : undefined
  const listed = agents.data?.agents.find((a) => a.op === engagement)?.name
  const name = parentRow
    ? (parentRow.agent_names[0] ?? parentRow.agent_type ?? engagement)
    : (listed ?? engagement) // FALLBACK-OK: AGT-1 (an engagement in neither the turn rows nor the session's agents is named by its id)
  useCrumb(key, name)
  useEscape(key, () => {
    nav.closeTo(index === 0 ? 'turn' : agentBladeKey(index - 1))
    return true
  })

  const [states, setStates] = useState<ReadonlyMap<number, PageState>>(new Map())
  const [asked, setAsked] = useState(1)
  const [localCursor, setLocalCursor] = useState<string | null>(null)
  const onState = useCallback((offset: number, s: PageState) => {
    setStates((m) => {
      const prev = m.get(offset)
      if (prev && prev.status === s.status && prev.rows === s.rows && prev.total === s.total && prev.message === s.message && prev.retry === s.retry) return m
      return new Map(m).set(offset, s)
    })
  }, [])

  const first = states.get(0)
  const rows = useMemo(() => {
    const out: AnyRow[] = []
    for (let i = 0; i < asked; i++) {
      const page = states.get(i * BAND_PAGE)
      if (page?.status !== 'ready') break
      out.push(...page.rows)
    }
    return out
  }, [states, asked])
  const loading = first === undefined || first.status === 'loading'
  const error = first?.status === 'error' ? first : null
  const page = paging(rows.length, first?.status === 'ready' ? first.total : 0) // FALLBACK-OK: AGT-1 (no total before the first page arrives)
  const nodes = useMemo(() => buildNodes(rows), [rows])
  const ids = useMemo(() => nodes.map((n) => n.id), [nodes])
  const selected = selectedRowId(rows, url, index)
  const cursorId = localCursor !== null && ids.includes(localCursor) ? localCursor : selected
  // TRN-54: each new cursor position is a new scroll request, so the selected row is in view when the blade opens compressed.
  const compactScroll = useMemo<ScrollRequest>(() => ({ n: cursorId === null ? 0 : ids.indexOf(cursorId) + 1, mode: 'nearest' }), [ids, cursorId])
  const stats = useMemo(() => statsFromRows(rows), [rows])
  const figures = parentRow
    ? { cost: parentRow.cost_usd, calls: parentRow.n_llm_calls, tools: parentRow.n_tool_calls, tokens: parentRow.tok_total, runMs: parentRow.run_ms }
    : { cost: stats.cost, calls: stats.calls, tools: stats.tools, tokens: stats.tokens, runMs: stats.runMs }
  const links = runLinks(parentRow, engagement)

  const open = useCallback(
    (id: string) => {
      const node = nodes.find((n) => n.id === id)
      if (!node) return
      const target = rowNav(node.row, index)
      setLocalCursor(id)
      if (target.nav === 'openAgent') nav.openAgent(target.from, target.engagement)
      else nav.openFromAgent(target.index, target.patch)
    },
    [nodes, index, nav],
  )
  const move = useCallback(
    (delta: 1 | -1) => {
      const next = moveCursor(ids, cursorId, delta)
      if (next !== null) setLocalCursor(next)
    },
    [ids, cursorId],
  )
  useBladeKeys(key, (e) => {
    switch (e.key) {
      case 'j':
      case 'ArrowDown':
        move(1)
        return true
      case 'k':
      case 'ArrowUp':
        move(-1)
        return true
      case 'Enter':
        if (cursorId !== null) open(cursorId)
        return true
      default:
        return false
    }
  })

  const items: Item[] = useMemo(() => nodes.map((node) => ({ type: 'row', key: node.id, node })), [nodes])
  const grid = useMemo(() => ledgerGrid(width), [width])
  const max = useMemo(() => maxByMeasure(items), [items])
  const toolNames = useMemo(() => toolNamesOfCalls(nodes), [nodes])
  const maxGapMs = useMemo(() => Math.max(0, ...nodes.filter((n) => n.row.type === 'gap').map((n) => (n.row.type === 'gap' ? n.row.dur_ms : 0))), [nodes])
  const env: RowEnv = {
    tz,
    grid,
    measure: activeMeasure(url.order, url.bars),
    max,
    costScale: costScaleOf(items),
    parent: { name: 'this agent', cost: parentRow?.cost_usd ?? stats.cost /* FALLBACK-OK: AGT-1 (a deep link has no parent row; the loaded rows stand in) */ },
    cursorId,
    onOpen: open,
  }

  const runLabel =
    links.length > 0 ? (
      <span className="text-body text-ink3">
        Run{' '}
        {links.map((l, i) => (
          <span key={l.engagement}>
            {i > 0 ? ' · ' : ''}
            {l.current ? (
              <b className="text-ink1">{l.label}</b>
            ) : (
              <button
                type="button"
                className="text-struct hover:underline"
                onClick={() => nav.replace({ ag: url.ag.map((e, j) => (j === index ? l.engagement : e)) })}
              >
                {l.label}
              </button>
            )}
          </span>
        ))}{' '}
        of {links.length}
      </span>
    ) : null

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 px-6 pb-3 pt-4">
        <div className="flex items-baseline gap-2">
          <h1 className="m-0 text-lead font-semibold text-ink1">{name}</h1>
          {runLabel}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-ink3">
          {parentRow ? <span>{parentRow.mode}</span> : null}
          <Money value={figures.cost} />
          <span>{fmt.count(figures.calls)} calls</span>
          <span>{fmt.count(figures.tools)} tools</span>
          <Tokens value={figures.tokens} />
          <Duration ms={figures.runMs} />
          {parentRow ? null : <span>{fmt.count(stats.rows)} rows loaded</span>}
        </div>
      </div>
      {compact && error === null && !loading ? (
        // At the 400 px parent width the ledger's columns overlap; use the turn blade's two-line compact rows (TRN-1).
        <div className="flex min-h-0 flex-1 flex-col border-t border-hair">
          <CompactList
            items={items}
            tz={tz}
            cursorId={cursorId}
            toolNames={toolNames}
            openAgents={NO_AGENTS}
            firstTurnIsHuman
            scroll={compactScroll}
            onOpen={open}
            onUnfold={() => {}}
            onShowAll={() => {}}
            onBandMore={() => {}}
            onBandRetry={() => {}}
          />
          {page.hasMore ? <ShowMore n={page.more} onMore={() => setAsked((n) => n + 1)} /> : null}
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {error ? (
          <ErrorCard noun="the agent's rows" message={error.message ?? undefined /* FALLBACK-OK: SYS-56 (no server message: the card's title stands alone) */} onRetry={error.retry} />
        ) : loading ? (
          <SkeletonRows count={4} rowHeight={ROW_H} />
        ) : (
          nodes.map((node) => {
            const r = node.row
            if (r.type === 'call') return <CallRowView key={node.id} node={node} env={env} toolNames={toolNames.get(r.id) ?? [] /* FALLBACK-OK: TRN-31 (no tools known yet) */} />
            if (r.type === 'tool') return <ToolRowView key={node.id} node={node} env={env} />
            if (r.type === 'agent') return <AgentRowView key={node.id} node={node} env={env} open={false} expandable={false} onToggle={() => {}} />
            if (r.type === 'compaction') return <CompactionRowView key={node.id} node={node} env={env} />
            return <GapRowTurn key={node.id} node={node} env={env} firstTurnIsHuman maxMs={maxGapMs} />
          })
        )}
        {error === null && !loading && page.hasMore ? <ShowMore n={page.more} onMore={() => setAsked((n) => n + 1)} /> : null}
      </div>
      )}
      {Array.from({ length: asked }, (_, i) => (
        <RowsLoader key={`${engagement}@${i * BAND_PAGE}`} engagement={engagement} offset={i * BAND_PAGE} onState={onState} />
      ))}
    </div>
  )
}
