// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixtures } from '../../api/__fixtures__'
import type { AgentRow, AnyRow, Detail, FindResult, TurnList, TurnRows } from '../../api/types'
import { responseCache } from '../../api/useApi'
import { CrumbProvider } from '../../shell/CrumbProvider'
import { useGlobalKeys } from '../../shell/keys'
import { useUrlState } from '../../state/url'
import { StatusHost, StatusProvider } from '../shared/status'
import { turn as sessionTurn } from '../session/testRows'
import { DetailBlade } from '../detail'
import { TurnBlade } from '../turn'
import { agent, at, call, tool } from '../turn/testRows'
import { AgentBlade } from './index'

const S = fixtures.sessionDetail.session.session
const T = (n: number) => `s/turn/${n}`
const FRESH = fixtures.turnRows.freshness as TurnRows['freshness']
const NESTED_ENG = 'e-nested'

const KID = call('k1', { depth: 1, sec: 211, context_tokens: 4096, steps: [{ step_id: 'k1', verb: 'say', summary: 'Nested call', snippet: '' }] })
const TOOL = tool('k2', { depth: 1, sec: 212, summary: 'Read the module' })
const NESTED: AgentRow = agent('nested', {
  depth: 1,
  sec: 213,
  runs: [{ engagement: NESTED_ENG, agent_name: 'nested', start_ms: at(213), end_ms: at(220), wall_ms: 7000 }],
})
const PARENT = agent('parent', { sec: 210, description: 'Survey', n_rows: 3 })

const TURNS: TurnList = {
  freshness: fixtures.sessionTurns.freshness as TurnList['freshness'],
  items: [sessionTurn(2, { turn: T(2), label: 'an ask', start_ms: at(200), end_ms: at(300), n_agents: 1 })],
}
const TURN_ROWS: TurnRows = {
  ...(fixtures.turnRows as unknown as TurnRows),
  freshness: FRESH,
  turn: { ...(fixtures.turnRows.turn as unknown as TurnRows['turn']), turn: T(2) },
  rows: [PARENT],
  range: null,
}
const DETAIL: Detail = {
  ...KID,
  type: undefined,
  freshness: FRESH,
  kind: 'call',
  position: { session: S, turn: T(2), display_id: 'T2', row: { type: 'call', id: KID.id }, depth: 1 },
  turn_cost_usd: 1,
  cost_in_usd: null,
  cost_out_usd: null,
  cost_cache_read_usd: null,
  cost_cache_write_usd: null,
  cost_basis: null,
  speed_tok_s: null,
  speed_basis: 'present',
  sections: [],
  cost_kinds: {
    reread: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
    new: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
    wrote: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
  },
  usage_src: 'src://nested',
} as unknown as Detail

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const empty = (kind: string): FindResult => ({ freshness: fixtures.sessionFind.freshness as FindResult['freshness'], kind, total: 0, hits: [], per_turn: {} })

interface Opts {
  fail?: boolean
  total?: number
  rows?: AnyRow[]
  calls?: string[]
  /** The session detail this blade's own `useApi` reads (same URL as the session blade's). */
  session?: unknown
}

function serve(o: Opts = {}) {
  const calls = o.calls ?? []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url)
      const u = new URL(url, 'http://x')
      const p = u.pathname
      if (p.includes('/api/ops/') && p.endsWith('/rows')) {
        if (o.fail) return reply(500, { error: 'agent boom', code: 'internal' })
        return reply(200, {
          freshness: FRESH,
          total: o.total ?? (o.rows ?? [KID, TOOL]).length,
          offset: Number(u.searchParams.get('offset') ?? 0),
          limit: 500,
          rows: o.rows ?? [KID, TOOL],
        })
      }
      if (p.includes('/api/ops/') && p.endsWith('/detail')) return reply(200, DETAIL)
      if (p.endsWith('/turns')) return reply(200, TURNS)
      if (p.includes('/api/turns/') && p.endsWith('/rows')) return reply(200, TURN_ROWS)
      if (/^\/api\/sessions\/[^/]+$/.test(p)) return reply(200, o.session ?? fixtures.sessionDetail)
      if (p.endsWith('/find')) return reply(200, empty(u.searchParams.get('kind') ?? 'waits'))
      if (p.endsWith('/resolve')) return reply(200, { freshness: FRESH, row: { type: 'call', id: KID.id }, turn: T(2), depth: 1 })
      return reply(200, fixtures.sessionDetail)
    }),
  )
  return calls
}

function AgentSlot({ compact = false }: { compact?: boolean }) {
  const url = useUrlState()
  return url.ag.length > 0 ? <AgentBlade width={compact ? 400 : 1004} compact={compact} index={0} /> : null
}

function Harness({ keys, focus, withTurn = false, withDetail = false, compact = false }: { keys: readonly string[]; focus: string; withTurn?: boolean; withDetail?: boolean; compact?: boolean }) {
  useGlobalKeys({ bladeKeys: keys, focusKey: focus, setFocusIndex: () => {}, closeRightmost: () => {}, togglePalette: () => {} })
  return (
    <>
      {withTurn ? <TurnBlade width={400} compact /> : null}
      <AgentSlot compact={compact} />
      {withDetail ? <DetailBlade width={1004} compact={false} /> : null}
      <StatusHost sessionOpen />
    </>
  )
}

function mount(query: string, o: { keys?: readonly string[]; withTurn?: boolean; withDetail?: boolean; compact?: boolean } = {}) {
  window.history.replaceState(null, '', `/?s=${encodeURIComponent(S)}&t=2&${query}`)
  return render(
    <CrumbProvider>
      <StatusProvider>
        <Harness keys={o.keys ?? ['turn', 'agent:0']} focus="agent:0" withTurn={o.withTurn} withDetail={o.withDetail} compact={o.compact} />
      </StatusProvider>
    </CrumbProvider>,
  )
}

const params = () => new URLSearchParams(window.location.search)
const press = (key: string) => fireEvent.keyDown(document.body, { key })
const cursor = () => document.querySelector('[data-cursor="true"][data-row-id]') as HTMLElement | null

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  responseCache.clear()
  vi.stubGlobal('ResizeObserver', NoopObserver)
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the agent blade (AGT-1)', () => {
  it('shows skeletons while the first page loads, then the rows in As-it-ran order', async () => {
    serve()
    mount('ag=e0')
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    expect(await screen.findByText('Nested call')).toBeTruthy()
    expect(screen.getByText('Read the module')).toBeTruthy()
    expect([...document.querySelectorAll('[data-row-id]')].map((n) => n.getAttribute('data-row-id'))).toEqual([KID.id, TOOL.id])
  })

  it('shows "Show N more" and asks for the next page on click', async () => {
    const calls = serve({ total: 1203, rows: [KID] })
    mount('ag=e0')
    fireEvent.click(await screen.findByRole('button', { name: 'Show 1202 more' }))
    await waitFor(() => expect(calls.some((u) => u.includes('/api/ops/') && u.includes('offset=500'))).toBe(true))
  })

  it('shows the error card with Retry when the page fails', async () => {
    const calls = serve({ fail: true })
    mount('ag=e0')
    expect(await screen.findByText("Couldn't load the agent's rows")).toBeTruthy()
    expect(screen.getByText('agent boom')).toBeTruthy()
    const before = calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(calls.length).toBeGreaterThan(before))
  })

  it('puts the call context size on the Tokens tooltip', async () => {
    serve()
    mount('ag=e0')
    await screen.findByText('Nested call')
    const callRow = screen.getByText('Nested call').closest('[data-row-id]') as HTMLElement
    const token = within(callRow).getByText('100')
    fireEvent.pointerEnter(token.parentElement!)
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/ctx 4\.1k/)
  })

  it('at the 400 px parent width draws two-line compact rows that still open the detail', async () => {
    serve()
    mount('ag=e0', { compact: true })
    const row = (await screen.findByText('Nested call')).closest('[data-row-id]') as HTMLElement
    expect(row.style.height).toBe('62px') // TRN-1 compact row height
    fireEvent.click(row)
    expect([params().get('ag'), params().get('step'), params().get('detail')]).toEqual(['e0', KID.id, '1'])
  })

  it('at the 400 px parent width scrolls the selected row into view', async () => {
    const many = Array.from({ length: 10 }, (_, i) => tool(`m${i}`, { depth: 1, sec: 220 + i, summary: `Step ${i}` }))
    serve({ rows: many, total: many.length })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(124)
    mount(`ag=e0&step=${encodeURIComponent(many[9].id)}&detail=1`, { compact: true })
    await screen.findByText('Step 9')
    const box = screen.getByLabelText('Rows of the turn')
    await waitFor(() => expect(box.scrollTop).toBeGreaterThan(0))
  })

  it('sums the loaded rows in the header when no parent agent row is available', async () => {
    serve()
    mount('ag=e0')
    await screen.findByText('Nested call')
    expect(screen.getByText('1 calls')).toBeTruthy()
    expect(screen.getByText('1 tools')).toBeTruthy()
    expect(screen.getByText('2 rows loaded')).toBeTruthy()
  })

  it('names the agent from the session agents list when no turn row matches (F2-2)', async () => {
    const detail = structuredClone(fixtures.sessionDetail) as unknown as { agents: unknown[] }
    detail.agents = [
      ...detail.agents,
      {
        op: 'e0',
        name: 'ask_opus',
        agent_type: 'opus',
        model: 'fixture-a',
        calls: 7,
        cost_usd: 0.42,
        kinds: { reread: { tok: 1, usd: 0.01 }, new: { tok: 1, usd: 0.02 }, wrote: { tok: 1, usd: 0.01 } },
        spawned_by: { call: `${T(2)}/llm_call/req_1`, turn: T(2) },
      },
    ]
    serve({ session: detail })
    mount('ag=e0')
    expect(await screen.findByRole('heading', { name: 'ask_opus' })).toBeTruthy()
  })
})

describe('opening rows from an agent blade (AGT-1)', () => {
  it('a nested agent row opens the next agent blade', async () => {
    serve({ rows: [NESTED] })
    mount('ag=e0')
    fireEvent.click(await screen.findByText('nested', { exact: false }))
    expect(params().get('ag')).toBe(`e0,${NESTED_ENG}`)
    expect(params().get('detail')).toBeNull()
  })

  it('a call row opens the detail blade over this agent', async () => {
    serve()
    mount('ag=e0')
    fireEvent.click(await screen.findByText('Nested call'))
    expect([params().get('ag'), params().get('step'), params().get('detail')]).toEqual(['e0', KID.id, '1'])
  })

  it('j and k move a local cursor and Enter opens its row', async () => {
    serve()
    mount('ag=e0')
    await screen.findByText('Nested call')
    press('j')
    expect(cursor()?.dataset.rowId).toBe(KID.id)
    press('j')
    expect(cursor()?.dataset.rowId).toBe(TOOL.id)
    press('Enter')
    expect([params().get('step'), params().get('detail')]).toEqual([TOOL.id, '1'])
  })

  it('Esc closes this agent blade', async () => {
    serve()
    mount('ag=e0')
    await screen.findByText('Nested call')
    press('Escape')
    expect(params().get('ag')).toBeNull()
  })

  it('the next agent in ag is highlighted; otherwise the detail step is', async () => {
    serve({ rows: [KID, NESTED] })
    mount('ag=e0,e-nested')
    await waitFor(() => expect(cursor()?.dataset.rowId).toBe(NESTED.id))
    cleanup()
    serve({ rows: [KID, NESTED] })
    mount(`ag=e0&step=${encodeURIComponent(KID.id)}&detail=1`)
    await waitFor(() => expect(cursor()?.dataset.rowId).toBe(KID.id))
  })
})

describe('the detail blade opened from an agent (AGT-3)', () => {
  it('resolves a step inside the agent and shows that row', async () => {
    const calls = serve({ rows: [KID, TOOL] })
    mount(`ag=e0&step=${encodeURIComponent(KID.id)}&detail=1`, { withTurn: true, withDetail: true })
    await waitFor(() => expect(calls.some((u) => u.includes('/resolve'))).toBe(true))
    const detail = await within(document.querySelector('[data-detail]') as HTMLElement).findByText('Nested call')
    expect(detail).toBeTruthy()
  })
})
