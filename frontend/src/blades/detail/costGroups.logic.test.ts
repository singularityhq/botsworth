import { describe, expect, it } from 'vitest'
import type { CostKinds } from '../../api/types'
import { formula, groupSum, groupsOf, groupsSum, rateOf } from './costGroups.logic'

/** `B/samples/cost_kinds_call4.json`: turn 1's call 4 (the team-lead Skill load) of the check session. */
const CALL4: CostKinds = {
  reread: {
    tok: 17086,
    usd: 0.0034172000000000004,
    rate_usd_per_mtok: 0.2,
    items: [{ label_key: 'reread', tok: 17086, usd: 0.0034172000000000004, estimated: false, op: null }],
  },
  new: {
    tok: 21314,
    usd: 0.17050400000000002,
    rate_usd_per_mtok: 7.999624659847988,
    items: [
      { label_key: 'input', tok: 2, usd: 8e-6, estimated: false, op: null },
      { label_key: 'remainder', tok: 21312, usd: 0.170496, estimated: true, op: null },
    ],
  },
  wrote: {
    tok: 219,
    usd: 0.00438,
    rate_usd_per_mtok: 20,
    items: [
      { label_key: 'thinking', tok: 19, usd: 0.00038, estimated: false, op: null },
      {
        label_key: 'tool_request',
        tok: 200.00000000000003,
        usd: 0.004000000000000001,
        estimated: true,
        op: 'claude_code/11cdbea2-90da-4611-a26f-124202f4bd47/tool_call/toolu_01AVL7c4VTgaJBvkMgxEdWAu',
      },
    ],
  },
}
const CALL4_USD = 0.1783012

describe('T1161 cost groups (QRY-43b)', () => {
  it('draws re-read, new and wrote in that order, in the kind colours', () => {
    const groups = groupsOf(CALL4, CALL4_USD)
    expect(groups.map((g) => g.key)).toEqual(['reread', 'new', 'wrote'])
    expect(groups.map((g) => g.color)).toEqual(['var(--cost-part-cache-read)', 'var(--cost-part-cache-write)', 'var(--cost-part-out)'])
    expect(groups.map((g) => g.tok)).toEqual([17086, 21314, 219])
    expect(groups.map((g) => g.shareText)).toEqual(['2%', '96%', '2%'])
  })

  it("sums each group's items to the group, and the groups to the call", () => {
    const groups = groupsOf(CALL4, CALL4_USD)
    for (const g of groups) expect(groupSum(g)).toBeCloseTo(g.usd, 12)
    expect(groupsSum(groups)).toBeCloseTo(CALL4_USD, 12)
  })

  it('names the tool of a tool item when the turn holds it, and keeps the part label alone otherwise', () => {
    const groups = groupsOf(CALL4, CALL4_USD, (op) => (op.endsWith('toolu_01AVL7c4VTgaJBvkMgxEdWAu') ? 'Skill team-lead' : null))
    expect(groups[2].items.map((i) => i.name)).toEqual(['Thinking', 'Tool request · Skill team-lead'])
    expect(groups[1].items.map((i) => i.name)).toEqual(['Uncached input', 'Everything else'])
  })

  it('has no groups when no kind is priced (a reported-only total, omp)', () => {
    const none: CostKinds = {
      reread: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
      new: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
      wrote: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
    }
    expect(groupsOf(none, 2.5)).toEqual([])
  })

  it('uses the wire rate for a group, and the parts’ own rate for an item', () => {
    const groups = groupsOf(CALL4, CALL4_USD)
    expect(groups[2].rate).toBe(20)
    expect(groups[0].items[0].rate).toBe(0.2)
    expect(groups[2].items[1].rate).toBeCloseTo(20, 12)
    expect(rateOf(0, 1)).toBeNull()
    expect(rateOf(null, 1)).toBeNull()
  })
})

describe('T1161 how a number was made (QRY-43b)', () => {
  it('prints tokens × rate per M = USD for an exact part', () => {
    expect(formula(19, 20, 0.00038)).toBe('19 × $20 per M = $0.000380')
    expect(formula(17086, 0.2, 0.0034172000000000004)).toBe('17,086 × $0.2 per M = $0.003417')
  })

  it('prints the same formula for an estimated part', () => {
    expect(formula(200.00000000000003, 4.000000000000001, 0.004)).toBe('200 × $4 per M = $0.004000')
    expect(formula(21312, 7.999624659847988, 0.170496)).toBe('21,312 × $8 per M = $0.170496')
  })

  it('states the figure alone when a part has no tokens', () => {
    expect(formula(null, null, 0)).toBe('$0.000000')
  })
})
