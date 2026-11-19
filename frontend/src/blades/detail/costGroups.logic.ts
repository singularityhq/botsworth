import type { CostKindItem, CostKinds } from '../../api/types'
import { fmt } from '../../lib/format'
import { KINDS, hasKinds, tipMoney, type KindKey } from '../shared/costBar.logic'
import { share } from './detail.logic'

/**
 * T1161 (QRY-43b): the call detail's three cost groups — re-read, new, wrote — each with its named parts (identical
 * names in one group numbered `· k of n`) and the formula behind every number. Pure: wire kinds in, groups and text
 * out. The components only draw them. Every sum here uses the stored exact values; the wire guarantees each kind's
 * items sum to it and the three kinds to the call (QRY-43), so nothing is re-derived from rounded text.
 */

/** The group order the detail shows: re-read, new, wrote. */
export const GROUP_ORDER: readonly KindKey[] = ['reread', 'new', 'wrote']

/**
 * QRY-43b: the label keys `cost_kinds` emits (`views/costs.py cost_kinds`), as words. A key this build does not know
 * prints its stored key — the API may grow a part without a new UI build.
 */
const LABELS: Readonly<Record<string, string>> = {
  reread: 'Re-read',
  input: 'Uncached input',
  thinking: 'Thinking',
  text: 'Text',
  tool_request: 'Tool request',
  tool_result: 'Tool result',
  remainder: 'Everything else',
}

/** The muted line under an estimated part: the same wording the tool carry tooltip uses. */
export const ESTIMATE_NOTE = 'estimated from characters of the log text'
/** A tool result is estimated from the logged text and the next call's write ratio (QRY-43a). */
export const TOOL_RESULT_ESTIMATE_NOTE = "estimated from characters of the log text and the next call's tokens per character"
/** S4: what the `new` remainder really holds. */
export const REMAINDER_NOTE = 'system prompt, your message, last reply and other context written to cache'
/** S4: after a compaction the remainder is the context written again. */
export const REMAINDER_AFTER_COMPACTION = 'Context written again after compaction'

export interface GroupItem extends CostKindItem {
  /** The part as words, with the tool's name after it when the item names a tool op. */
  name: string
  /** S4: one muted line under the row (what the remainder holds); null for most parts. */
  note: string | null
  /** D: how this part's tokens were estimated. */
  estimateNote: string
  /** USD per million tokens: the item's own `usd / tok × 1e6`; null without tokens. */
  rate: number | null
}

export interface CostGroup {
  key: KindKey
  label: string
  color: string
  tok: number | null
  usd: number
  /** The kind's `rate_usd_per_mtok` when the API carries one, else its own `usd / tok × 1e6`. */
  rate: number | null
  /** Integer `N%` of the call, null when the call has no whole to take a share of. */
  shareText: string | null
  /** S2: the group is one exact part, so the header states it and the list adds nothing. */
  singleExact: boolean
  items: GroupItem[]
}

/** USD per million tokens of a part: `usd / tok × 1e6`; null when it has no tokens. */
export function rateOf(tok: number | null, usd: number): number | null {
  return tok !== null && tok > 0 ? (usd / tok) * 1_000_000 : null
}

/**
 * QRY-43b: the groups of a call, in `GROUP_ORDER`. A call with no priced kind (a reported-only total, omp) has no
 * groups at all; its total stays in the hero. A kind the wire leaves null inside a priced call counts as $0. When the
 * call is the first after a compaction, the `new` remainder is the context written again (QRY-30a). A 0-token
 * estimated part draws no row (DET-12a: its $ is 0, so the sums stay).
 */
export function groupsOf(
  kinds: CostKinds,
  callUsd: number | null,
  toolName?: (op: string) => string | null,
  opts: { afterCompaction?: boolean } = {},
): CostGroup[] {
  if (!hasKinds(kinds)) return []
  return GROUP_ORDER.map((key) => {
    const k = kinds[key]
    const usd = k.usd ?? 0 // FALLBACK-OK: QRY-43 (a priced call's missing kind counts as 0)
    const meta = KINDS.find((m) => m.key === key)!
    // DET-12a: a 0-token estimated part is $0 noise (its usd is tok × rate); a $-carrying remainder stays drawn so
    // the rows keep summing to the kind (QRY-43b).
    const drawn = k.items.filter((item) => !(item.estimated && item.tok === 0 && item.usd === 0))
    const singleExact = drawn.length === 1 && !drawn[0].estimated
    const items = singleExact ? [] : drawn.map((item) => {
      const named = item.op == null ? null : (toolName?.(item.op) ?? null) // FALLBACK-OK: QRY-43b (a tool op outside the loaded rows has no name; the part label stands alone)
      const base = LABELS[item.label_key] ?? item.label_key // FALLBACK-OK: QRY-43b (an unknown part key prints its stored key)
      const remainder = item.label_key === 'remainder' && key === 'new'
      const label = remainder && opts.afterCompaction === true ? REMAINDER_AFTER_COMPACTION : base
      return {
        ...item,
        name: named === null ? label : `${label} · ${named}`,
        note: remainder && opts.afterCompaction !== true ? REMAINDER_NOTE : null,
        estimateNote: item.label_key === 'tool_result' ? TOOL_RESULT_ESTIMATE_NOTE : ESTIMATE_NOTE,
        rate: rateOf(item.tok, item.usd),
      }
    })
    disambiguateNames(items)
    return {
      key,
      label: meta.label,
      color: meta.color,
      tok: k.tok,
      usd,
      rate: k.rate_usd_per_mtok ?? rateOf(k.tok, usd),
      shareText: share(usd, callUsd),
      singleExact,
      items,
    }
  })
}

/** T1161 (QRY-43b): items of one group that ended up with the same name get their position among them appended — `· 2 of 4` — so identical labels stay tellable apart; a unique name is unchanged. Mutates the freshly built items in place. */
function disambiguateNames(items: GroupItem[]): void {
  const totals = new Map<string, number>()
  for (const it of items) {
    const n = totals.get(it.name)
    totals.set(it.name, n === undefined ? 1 : n + 1)
  }
  const seen = new Map<string, number>()
  for (const it of items) {
    const total = totals.get(it.name)
    if (total === undefined) throw new Error(`cost part name not counted: ${it.name}`) // every item was counted above
    if (total < 2) continue
    const before = seen.get(it.name)
    const pos = before === undefined ? 1 : before + 1
    seen.set(it.name, pos)
    it.name = `${it.name} · ${pos} of ${total}`
  }
}

/** Σ of a group's drawn parts; a single-exact group draws none — its header is the part. Use `groupsSum` for the call's exact total. */
export function groupSum(g: CostGroup): number {
  return g.items.reduce((s, i) => s + i.usd, 0)
}

/** Σ groups; QRY-43 guarantees this equals the call's `cost_usd` (the group sum test's seam). */
export function groupsSum(groups: readonly CostGroup[]): number {
  return groups.reduce((s, g) => s + g.usd, 0)
}

/**
 * `<tokens> × $<rate> per M = $<usd>`: how one number was made (QRY-43b). The rate prints at six significant
 * digits, enough that the multiplication reproduces the shown $ to its last digit; `$20`, `$0.2`, `$7.99962`.
 */
export function formula(tok: number | null, rate: number | null, usd: number): string {
  // FALLBACK-OK: QRY-43b (a part with no tokens, or a $0 kind with no rate, states the figure alone)
  if (tok === null || rate === null) return tipMoney(usd)
  return `${fmt.count(Math.round(tok))} × $${Number(rate.toPrecision(6))} per M = ${tipMoney(usd)}`
}
