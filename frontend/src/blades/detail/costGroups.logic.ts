import type { CostKindItem, CostKinds } from '../../api/types'
import { fmt } from '../../lib/format'
import { KINDS, hasKinds, tipMoney, type KindKey } from '../shared/costBar.logic'
import { share } from './detail.logic'

/**
 * T1161 (QRY-43b): the call detail's three cost groups — re-read, new, wrote — each with its named parts and the
 * formula behind every number. Pure: wire kinds in, groups and text out. The components only draw them. Every sum
 * here uses the stored exact values; the wire guarantees each kind's items sum to it and the three kinds to the call
 * (QRY-43), so nothing is re-derived from rounded text.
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

/** The muted line under an estimated number: the same wording the tool carry tooltip uses. */
export const ESTIMATE_NOTE = 'estimated from characters of the log text'

export interface GroupItem extends CostKindItem {
  /** The part as words, with the tool's name after it when the item names a tool op. */
  name: string
  /** Tokens per million USD: the item's own `usd / tok × 1e6`; null without tokens. */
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
  items: GroupItem[]
}

/** Tokens per million USD of a part: `usd / tok × 1e6`; null when it has no tokens. */
export function rateOf(tok: number | null, usd: number): number | null {
  return tok !== null && tok > 0 ? (usd / tok) * 1_000_000 : null
}

/**
 * QRY-43b: the groups of a call, in `GROUP_ORDER`. A call with no priced kind (a reported-only total, omp) has no
 * groups at all; its total stays in the hero. A kind the wire leaves null inside a priced call counts as $0.
 */
export function groupsOf(kinds: CostKinds, callUsd: number | null, toolName?: (op: string) => string | null): CostGroup[] {
  if (!hasKinds(kinds)) return []
  return GROUP_ORDER.map((key) => {
    const k = kinds[key]
    const usd = k.usd ?? 0 // FALLBACK-OK: QRY-43 (a priced call's missing kind counts as 0)
    const meta = KINDS.find((m) => m.key === key)!
    const items = k.items.map((item) => {
      const named = item.op === undefined || item.op === null ? null : (toolName?.(item.op) ?? null)
      const base = LABELS[item.label_key] ?? item.label_key // FALLBACK-OK: QRY-43b (an unknown part key prints its stored key)
      return { ...item, name: named === null ? base : `${base} · ${named}`, rate: rateOf(item.tok, item.usd) }
    })
    return {
      key,
      label: meta.label,
      color: meta.color,
      tok: k.tok,
      usd,
      rate: k.rate_usd_per_mtok ?? rateOf(k.tok, usd),
      shareText: share(usd, callUsd),
      items,
    }
  })
}

/** Σ items of a group; QRY-43b guarantees this equals the group's `usd` (the group sum test's seam). */
export function groupSum(g: CostGroup): number {
  return g.items.reduce((s, i) => s + i.usd, 0)
}

/** Σ groups; QRY-43 guarantees this equals the call's `cost_usd` (the group sum test's seam). */
export function groupsSum(groups: readonly CostGroup[]): number {
  return groups.reduce((s, g) => s + g.usd, 0)
}

/**
 * `<tokens> × $<rate> per M = $<usd>`: how one number was made (QRY-43b). The rate prints at four significant
 * digits — enough to check the multiplication by eye; `$20`, `$0.2`, `$8`.
 */
export function formula(tok: number | null, rate: number | null, usd: number): string {
  // FALLBACK-OK: QRY-43b (a part with no tokens, or a $0 kind with no rate, states the figure alone)
  if (tok === null || rate === null) return tipMoney(usd)
  return `${fmt.count(Math.round(tok))} × $${Number(rate.toPrecision(4))} per M = ${tipMoney(usd)}`
}
