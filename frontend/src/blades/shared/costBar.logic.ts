import type { Kinds } from '../../api/types'

/**
 * T1161: the pure rules of the cost bars and their tooltips. One place for the three kinds (QRY-43), the S-b bar
 * scale, the ≈ money rounding and the small formats the tooltips print. Components draw; nothing here renders.
 */

/** QRY-43: the three cost kinds, in tooltip-row order. Plain input is folded into `new` (under 0.1 %). */
export type KindKey = 'reread' | 'new' | 'wrote'

export const KINDS: readonly { key: KindKey; label: string; color: string }[] = [
  { key: 'reread', label: 're-read', color: 'var(--cost-part-cache-read)' },
  { key: 'new', label: 'new', color: 'var(--cost-part-cache-write)' },
  { key: 'wrote', label: 'wrote', color: 'var(--cost-part-out)' },
]

/** A kind's USD, 0 when the wire carries null (a row with parts always prices a missing kind as 0). */
export function kindUsd(k: Kinds, key: KindKey): number {
  return k[key].usd ?? 0 // FALLBACK-OK: QRY-43 (a row with priced kinds sums a missing one as 0; a row with none draws no bar)
}

/** The kind tokens a row shows in its tooltip total, null when no kind carries tokens (QRY-43 null kinds). */
export function kindsTokTotal(k: Kinds): number | null {
  let sum: number | null = null
  for (const kind of KINDS) {
    const tok = k[kind.key].tok
    if (tok !== null) sum = (sum ?? 0) + tok // FALLBACK-OK: QRY-43 (a row with no kind tokens sums the ones it has)
  }
  return sum
}

/**
 * A row's cost from its kinds: reread + new + wrote (QRY-43: this equals the row's `cost_usd`). Null when every kind
 * USD is null — a reported-total-only row (omp) draws no segments then.
 */
export function kindsTotal(k: Kinds): number | null {
  let sum: number | null = null
  for (const kind of KINDS) {
    const usd = k[kind.key].usd
    if (usd !== null) sum = (sum ?? 0) + usd // FALLBACK-OK: QRY-43 (a row with no priced kind keeps the null)
  }
  return sum
}

/** QRY-43: true when at least one kind carries a USD part — a bar with segments exists only then. */
export function hasKinds(k: Kinds): boolean {
  return KINDS.some((kind) => k[kind.key].usd !== null)
}

/** S-b: a drawn bar is never thinner than this, so a small sibling still shows a mark beside the list's largest row. */
export const MIN_BAR_PX = 2

/**
 * The S-b bar width in px: the row's cost against the largest sibling in the list, clamped at the track (the total
 * row passes its own cost as `scale` and lands full-width) and at least `MIN_BAR_PX` when the row has a cost. 0 draws
 * no bar.
 */
export function costBarWidth(cost: number, scale: number, track: number): number {
  // FALLBACK-OK: S-b (no priced sibling, or a zero-cost row: no bar to draw)
  if (!(scale > 0) || !(cost > 0)) return 0
  return Math.min(Math.max((cost / scale) * track, MIN_BAR_PX), track)
}

/**
 * T1161 rounding for ≈ amounts shown beside a list: under $0.01 one significant digit, to $1 two, then two
 * decimals. A value that close to a boundary is stated at the boundary it rounds to, never with the next digit's
 * precision: from $0.0095 the one significant digit is $0.01, and a two-digit rounding that reaches $1 prints
 * `≈$1.0`.
 */
export function approxMoney(v: number | null): string {
  // FALLBACK-OK: QRY-30a (no call-before: no estimate to print)
  if (v === null) return '—'
  if (v === 0) return '≈$0'
  if (v >= 1) return `≈$${v.toFixed(2)}`
  if (v < 0.01) return v >= 0.0095 ? '≈$0.01' : `≈$${v.toFixed(oneSigDigits(v))}`
  const two = v.toFixed(oneSigDigits(v) + 1)
  const rounded = Number(two)
  if (rounded >= 1) return '≈$1.0'
  // A value that rounds up into $0.10 or above belongs to the two-decimal band: 0.0995 prints $0.10, not $0.100.
  if (rounded >= 0.1) return `≈$${rounded.toFixed(2)}`
  return `≈$${two}`
}

/** Decimals that print exactly one significant digit of `v` (0 < v < 1). */
function oneSigDigits(v: number): number {
  return Math.max(0, -Math.floor(Math.log10(Math.abs(v))))
}

/** Money inside a tooltip: exact enough to add up by eye — 6 decimals under $1, the list's 2 above it. */
export function tipMoney(v: number | null): string {
  if (v === null) return '—'
  return v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(6)}`
}

/** Share of a row as the tooltip prints it: 2 decimals under 1 %, one above. */
export function pctText(share: number): string {
  const p = share * 100
  return `${p < 1 ? p.toFixed(2) : p.toFixed(1)}%`
}

/** `224k`: the context sizes a compaction sub-line prints, rounded to thousands. */
export function tokK(n: number | null): string {
  // FALLBACK-OK: QRY-30a (a compaction event without recorded token counts prints —)
  return n === null ? '—' : `${Math.round(n / 1000)}k`
}

/** The first call after a compaction writes a fresh cache (QRY-30a `after_compaction`): its `new` kind's label. */
export const FRESH_CACHE = 'fresh cache after compaction'

/** QRY-30a: the compaction way as words. */
export function compactionWay(way: 'summary' | 'note'): string {
  return way === 'note' ? 'plugin reload, no model call' : 'model summary'
}

/** `Compaction (manual)`: the C2 title. */
export function compactionTitle(trigger: 'manual' | 'auto' | 'unknown'): string {
  return `Compaction (${trigger})`
}

/** QRY-43a: the asking call is two before the first re-reading call; null when nothing re-read it yet. */
export function askedCallOf(readFirstCall: number | null): number | null {
  return readFirstCall === null ? null : readFirstCall - 2
}
