import { describe, expect, it } from 'vitest'
import { agent, at, call, gap, tool } from '../turn/testRows'
import { agentRowForEngagement, moveCursor, paging, rowNav, runLinks, selectedRowId, statsFromRows, turnAgentNav } from './agent.logic'

const MULTI = agent('ag', {
  runs: [
    { engagement: 'e1', agent_name: 'a', start_ms: at(10), end_ms: at(20), wall_ms: 10_000 },
    { engagement: 'e2', agent_name: 'a', start_ms: at(30), end_ms: at(40), wall_ms: 10_000 },
  ],
})

describe('AGT-1: click-to-nav mapping inside an agent blade', () => {
  it('an agent row opens the next agent blade from this index, at its first run', () => {
    expect(rowNav(MULTI, 2)).toEqual({ nav: 'openAgent', from: 2, engagement: 'e1' })
  })

  it('a call row opens the detail blade over this agent', () => {
    const r = call('c1')
    expect(rowNav(r, 1)).toEqual({ nav: 'openFromAgent', index: 1, patch: { step: r.id, detail: true } })
  })

  it('a tool row opens the detail blade over this agent', () => {
    const r = tool('t1')
    expect(rowNav(r, 0)).toEqual({ nav: 'openFromAgent', index: 0, patch: { step: r.id, detail: true } })
  })

  it('an agent row with no run is a broken wire value', () => {
    expect(() => rowNav(agent('ag', { runs: [] }), 0)).toThrow(/no run/)
  })
})

describe('T1161: the turn blade cursor for an opened agent', () => {
  it('finds the agent row whose first run is the engagement', () => {
    expect(agentRowForEngagement([MULTI], 'e1')).toBe(MULTI)
  })

  it('matches any run of a multi-run agent row, not only the first', () => {
    expect(agentRowForEngagement([MULTI], 'e2')).toBe(MULTI)
  })

  it('returns null for an unknown engagement', () => {
    expect(agentRowForEngagement([MULTI], 'elsewhere')).toBeNull()
    expect(agentRowForEngagement([MULTI], undefined)).toBeNull()
  })
})

describe('AGT-2: click-to-nav mapping in the turn blade', () => {
  it('an agent row opens the first blade with the agent row as the step', () => {
    const r = agent('ag')
    expect(turnAgentNav(r)).toEqual({ from: null, engagement: r.runs[0]!.engagement, patch: { step: r.id } })
  })

  it('a non-agent row has no agent target', () => {
    expect(turnAgentNav(call('c1'))).toBeNull()
    expect(turnAgentNav(undefined)).toBeNull()
  })
})

describe('AGT-1: row selection', () => {
  const nested = agent('nested', { runs: [{ engagement: 'e-next', agent_name: 'n', start_ms: at(1), end_ms: at(2), wall_ms: 1000 }] })
  const rows = [call('c1'), nested, tool('t1')]

  it('the next agent in ag selects its agent row', () => {
    expect(selectedRowId(rows, { ag: ['e0', 'e-next'], step: nested.id, detail: true }, 0)).toBe(nested.id)
  })

  it('with no next agent, the detail step selects its row', () => {
    expect(selectedRowId(rows, { ag: ['e0'], step: rows[2]!.id, detail: true }, 0)).toBe(rows[2]!.id)
  })

  it('with no next agent and no detail, no row is highlighted', () => {
    expect(selectedRowId(rows, { ag: ['e0'], step: rows[2]!.id, detail: false }, 0)).toBeNull()
  })

  it('a next agent that is not loaded selects nothing', () => {
    expect(selectedRowId(rows, { ag: ['e0', 'unknown'], step: rows[2]!.id, detail: true }, 0)).toBe(rows[2]!.id)
  })
})

describe('AGT-1: paging state', () => {
  it('offers the missing rows and the offset of the next page', () => {
    expect(paging(500, 1203)).toEqual({ total: 1203, loaded: 500, more: 703, hasMore: true, nextOffset: 500 })
  })

  it('has no fold once every row is loaded', () => {
    expect(paging(2, 2).hasMore).toBe(false)
    expect(paging(4, 2).more).toBe(0)
  })

  it('rejects negative or fractional counts', () => {
    expect(() => paging(-1, 2)).toThrow(/non-negative/)
    expect(() => paging(1, 2.5)).toThrow(/non-negative/)
  })
})

describe('AGT-1: local cursor', () => {
  const ids = ['a', 'b', 'c']

  it('starts at the first row and stops at the ends', () => {
    expect(moveCursor(ids, null, 1)).toBe('a')
    expect(moveCursor(ids, 'a', -1)).toBe('a')
    expect(moveCursor(ids, 'c', 1)).toBe('c')
  })

  it('an id outside the list starts from the nearest end', () => {
    expect(moveCursor(ids, 'gone', 1)).toBe('a')
    expect(moveCursor(ids, 'gone', -1)).toBe('c')
  })

  it('an empty list has no cursor', () => {
    expect(moveCursor([], null, 1)).toBeNull()
  })
})

describe('AGT-1: header run links', () => {
  it('lists the runs of a multi-run agent row and marks the open one', () => {
    expect(runLinks(MULTI, 'e2')).toEqual([
      { engagement: 'e1', label: '1', current: false },
      { engagement: 'e2', label: '2', current: true },
    ])
  })

  it('a single-run agent row has no run links', () => {
    expect(runLinks(agent('ag'), 'e1')).toEqual([])
    expect(runLinks(undefined, 'e1')).toEqual([])
  })
})

describe('AGT-1: header figures from loaded rows', () => {
  it('sums money, calls, tools and tokens and measures the run time', () => {
    const rows = [
      call('c1', { cost_usd: 0.5, tok: { in: 1, cache_read: 0, cache_write: 0, cache_write_5m: null, cache_write_1h: null, out: 1, reasoning: null, total: 100 }, sec: 10 }),
      tool('t1', { sec: 20 }),
      agent('a1', { cost_usd: 1.5, tok_total: 200, sec: 30, runs: [{ engagement: 'e1', agent_name: 'a', start_ms: at(30), end_ms: at(50), wall_ms: 20_000 }] }),
      gap(60, 5),
    ]
    expect(statsFromRows(rows)).toEqual({ cost: 2, calls: 1, tools: 1, tokens: 300, runMs: 55_000, rows: 4 })
  })

  it('leaves absent figures null', () => {
    const s = statsFromRows([tool('t1')])
    expect([s.cost, s.tokens, s.runMs]).toEqual([null, null, 2000])
  })
})
