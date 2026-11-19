import { describe, expect, it } from 'vitest'
import type { CostKinds } from '../../api/types'
import {
  ESTIMATE_NOTE, REMAINDER_AFTER_COMPACTION, REMAINDER_NOTE, TOOL_RESULT_ESTIMATE_NOTE, formula, groupSum, groupsOf, groupsSum, rateOf,
} from './costGroups.logic'

/** `B/samples/cost_kinds_call4.json`: the team-lead skill-load call of the check session, as the API sends it. */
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

  it("sums each group's drawn parts to the group, and the groups to the call", () => {
    const groups = groupsOf(CALL4, CALL4_USD)
    for (const g of groups) {
      if (g.singleExact) {
        // S2: the one exact part is the header; the list adds nothing.
        expect(g.items).toEqual([])
      } else {
        expect(groupSum(g)).toBeCloseTo(g.usd, 12)
      }
    }
    expect(groups[0].usd).toBeCloseTo(CALL4.reread.items[0].usd, 12)
    expect(groupsSum(groups)).toBeCloseTo(CALL4_USD, 12)
  })

  it('drops a single exact part from the list and keeps the kind as the group', () => {
    const groups = groupsOf(CALL4, CALL4_USD)
    expect(groups.map((g) => g.singleExact)).toEqual([true, false, false])
    expect(groups[1].singleExact).toBe(false) // two parts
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
    expect(groups[1].items[0].rate).toBeCloseTo(4, 12)
    expect(groups[2].items[1].rate).toBeCloseTo(20, 12)
    expect(rateOf(0, 1)).toBeNull()
    expect(rateOf(null, 1)).toBeNull()
  })

  it('prints no percent when the call has no whole (SYS-29)', () => {
    expect(groupsOf(CALL4, 0).map((g) => g.shareText)).toEqual([null, null, null])
  })
})

describe('T1161: identical part labels within a group (QRY-43b)', () => {
  /** Four tool results of one call, all naming the same tool — call 28 of turn 1 on the check session, as the API sends it. */
  const DUP4: CostKinds = {
    reread: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
    new: {
      tok: 2000,
      usd: 0.0016,
      rate_usd_per_mtok: 8,
      items: [
        { label_key: 'tool_result', tok: 500, usd: 0.0004, estimated: true, op: 's/tool/r1' },
        { label_key: 'tool_result', tok: 500, usd: 0.0004, estimated: true, op: 's/tool/r2' },
        { label_key: 'tool_result', tok: 500, usd: 0.0004, estimated: true, op: 's/tool/r3' },
        { label_key: 'tool_result', tok: 500, usd: 0.0004, estimated: true, op: 's/tool/r4' },
      ],
    },
    wrote: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
  }
  const sameTool = () => 'other mcp__agentgrid__grid_assign_task'

  it('numbers items that share one name, in group order: · 1 of 4 .. · 4 of 4', () => {
    const groups = groupsOf(DUP4, 0.0016, sameTool)
    const items = groups.find((g) => g.key === 'new')!.items
    expect(items.map((i) => i.name)).toEqual([1, 2, 3, 4].map((k) => `Tool result · ${sameTool()} · ${k} of 4`))
  })

  it('keeps each item its own op link, in order', () => {
    const items = groupsOf(DUP4, 0.0016, sameTool).find((g) => g.key === 'new')!.items
    expect(items.map((i) => i.op)).toEqual(['s/tool/r1', 's/tool/r2', 's/tool/r3', 's/tool/r4'])
  })

  it('leaves a group whose item names differ unchanged', () => {
    const groups = groupsOf(CALL4, CALL4_USD, (op) => (op.endsWith('toolu_01AVL7c4VTgaJBvkMgxEdWAu') ? 'Skill team-lead' : null))
    expect(groups.find((g) => g.key === 'wrote')!.items.map((i) => i.name)).toEqual(['Thinking', 'Tool request · Skill team-lead'])
  })
})

describe('T1161 a 0-token estimated part draws no row (QRY-43a, DET-12a)', () => {
  /** Call 4's kinds with a clamped tool result beside a live one: the clamp leaves 0 tokens and $0, only noise as a row. */
  const CLAMPED: CostKinds = {
    reread: CALL4.reread,
    new: {
      tok: 21314,
      usd: 0.170504,
      rate_usd_per_mtok: 7.999624659847988,
      items: [
        { label_key: 'input', tok: 2, usd: 8e-6, estimated: false, op: null },
        { label_key: 'tool_result', tok: 0, usd: 0, estimated: true, op: 'claude_code/11cdbea2-90da-4611-a26f-124202f4bd47/tool_call/toolu_CLAMPED0' },
        { label_key: 'tool_result', tok: 500, usd: 0.0004, estimated: true, op: 'claude_code/11cdbea2-90da-4611-a26f-124202f4bd47/tool_call/toolu_CLAMPED1' },
        { label_key: 'remainder', tok: 20812, usd: 0.170096, estimated: true, op: null },
      ],
    },
    wrote: CALL4.wrote,
  }
  const sameTool = () => 'other mcp__agentgrid__grid_assign_task'

  it('drops the 0-token estimated tool result without touching the group or call sums', () => {
    const newGroup = groupsOf(CLAMPED, CALL4_USD, sameTool).find((g) => g.key === 'new')!
    expect(newGroup.items.some((i) => i.tok === 0 && i.usd === 0)).toBe(false)
    expect(newGroup.items.map((i) => i.label_key)).toEqual(['input', 'tool_result', 'remainder'])
    expect(groupSum(newGroup)).toBeCloseTo(newGroup.usd, 12)
    expect(groupsSum(groupsOf(CLAMPED, CALL4_USD, sameTool))).toBeCloseTo(CALL4_USD, 12)
  })

  it('counts k of n over the drawn rows only', () => {
    const items = groupsOf(CLAMPED, CALL4_USD, sameTool).find((g) => g.key === 'new')!.items
    expect(items.find((i) => i.label_key === 'tool_result')!.name).toBe(`Tool result · ${sameTool()}`)
  })

  it('keeps an exact part with 0 tokens', () => {
    const kinds: CostKinds = {
      ...CLAMPED,
      wrote: { tok: 0, usd: 0, rate_usd_per_mtok: null, items: [{ label_key: 'thinking', tok: 0, usd: 0, estimated: false, op: null }] },
    }
    const group = groupsOf(kinds, CALL4_USD, sameTool).find((g) => g.key === 'wrote')!
    expect(group.singleExact).toBe(true)
    expect(group.items).toEqual([])
  })

  it('draws a group whose items are all dropped as its header alone', () => {
    const kinds: CostKinds = {
      reread: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
      new: { tok: 0, usd: 0, rate_usd_per_mtok: null, items: [{ label_key: 'tool_result', tok: 0, usd: 0, estimated: true, op: 's/tool/r0' }] },
      wrote: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
    }
    const group = groupsOf(kinds, 0, sameTool).find((g) => g.key === 'new')!
    expect(group.items).toEqual([])
    expect(group.singleExact).toBe(false)
  })
})

describe('T1161 the remainder and its estimate note (S4, D)', () => {
  it('labels the new remainder and says what it holds', () => {
    const newGroup = groupsOf(CALL4, CALL4_USD)[1]
    const remainder = newGroup.items.find((i) => i.label_key === 'remainder')!
    expect(remainder.name).toBe('Everything else')
    expect(remainder.note).toBe(REMAINDER_NOTE)
    expect(remainder.estimateNote).toBe(ESTIMATE_NOTE)
  })

  it('calls it the context written again after a compaction', () => {
    const newGroup = groupsOf(CALL4, CALL4_USD, undefined, { afterCompaction: true })[1]
    const remainder = newGroup.items.find((i) => i.label_key === 'remainder')!
    expect(remainder.name).toBe(REMAINDER_AFTER_COMPACTION)
    expect(remainder.note).toBeNull()
  })

  it('names the next call’s write ratio in a tool result’s note', () => {
    const kinds: CostKinds = {
      reread: CALL4.reread,
      new: {
        tok: 10, usd: 0.001, rate_usd_per_mtok: 100,
        items: [{ label_key: 'tool_result', tok: 10, usd: 0.001, estimated: true, op: null }],
      },
      wrote: CALL4.wrote,
    }
    const item = groupsOf(kinds, CALL4_USD)[1].items[0]
    expect(item.estimateNote).toBe(TOOL_RESULT_ESTIMATE_NOTE)
    expect(TOOL_RESULT_ESTIMATE_NOTE).toContain("next call's tokens per character")
  })
})

describe('T1161 how a number was made (QRY-43b)', () => {
  it('prints tokens × rate per M = USD for an exact part', () => {
    expect(formula(19, 20, 0.00038)).toBe('19 × $20 per M = $0.000380')
    expect(formula(17086, 0.2, 0.0034172000000000004)).toBe('17,086 × $0.2 per M = $0.003417')
  })

  it('prints the rate at six significant digits, enough to check the multiplication (D)', () => {
    expect(formula(200.00000000000003, 4.000000000000001, 0.004)).toBe('200 × $4 per M = $0.004000')
    expect(formula(21312, 7.999624659847988, 0.170496)).toBe('21,312 × $7.99962 per M = $0.170496')
    expect(formula(362, 20.000000000000004, 0.00724)).toBe('362 × $20 per M = $0.007240')
  })

  it('states the figure alone when a part has no tokens', () => {
    expect(formula(null, null, 0)).toBe('$0.000000')
  })
})
