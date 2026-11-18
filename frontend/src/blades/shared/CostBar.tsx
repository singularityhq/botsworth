import { useState } from 'react'
import type { Kinds } from '../../api/types'
import { Tooltip } from '../../ui/Tooltip'
import { segmentWidths } from './answers.logic'
import { KINDS, costBarWidth, hasKinds, kindUsd, type KindKey } from './costBar.logic'

export interface CostBarProps {
  /** QRY-43: the row's three cost kinds. */
  kinds: Kinds
  /** S-b: the largest sibling cost in this list; the total row passes its own cost for a full-width bar. */
  scale: number
  /** The bar column's width in px (SYS-39). */
  track?: number
  /** Tooltip content, given the kind whose segment the pointer rests on (null: the bar as a whole). */
  tip: (hovered: KindKey | null) => React.ReactNode
}

/**
 * T1161 (S-b): the cost bar of a list row — segments in the three kind colours, its width the row's cost against the
 * largest sibling in the list, at least 2 px per drawn segment, right-anchored in its track. The hover is the shared
 * delayed Tooltip; the hovered segment's kind reaches the tooltip through `tip`. A row with no priced kind (QRY-43
 * null USD) draws no bar — its $ figure stays in the row's cost cell.
 */
export function CostBar({ kinds, scale, track = 104, tip }: CostBarProps) {
  const [hover, setHover] = useState<KindKey | null>(null)
  if (!hasKinds(kinds)) return <span className="flex shrink-0 justify-end" style={{ width: track }} aria-hidden="true" />
  const shown = KINDS.filter((k) => kindUsd(kinds, k.key) > 0)
  const total = KINDS.reduce((sum, k) => sum + kindUsd(kinds, k.key), 0)
  const outer = costBarWidth(total, scale, track)
  if (outer <= 0) return <span className="flex shrink-0 justify-end" style={{ width: track }} aria-hidden="true" />
  const widths = segmentWidths(shown.map((k) => kindUsd(kinds, k.key)), outer)
  return (
    <Tooltip content={tip(hover)}>
      <span className="flex h-2 shrink-0 items-center justify-end" style={{ width: track }} onPointerLeave={() => setHover(null)}>
        <span className="flex h-2 overflow-hidden rounded-[2px]" style={{ width: outer }}>
          {shown.map((k, i) => (
            <i
              key={k.key}
              className="block h-2"
              style={{ width: widths[i], background: k.color }}
              onPointerEnter={() => setHover(k.key)}
              onPointerLeave={() => setHover(null)}
            />
          ))}
        </span>
      </span>
    </Tooltip>
  )
}

export interface GhostBarProps {
  /** The ≈ estimate the bar draws: a tool carry (QRY-43a) or a compaction's request (QRY-30a). Never in a total. */
  usd: number | null
  /** The same $ scale as that list's solid bars: the largest call or tool row in it. */
  scale: number
  track?: number
  tip: React.ReactNode
}

/**
 * T1161: the ghost bar of an estimate row — a dashed outline, no fill, the same $ scale as the list's solid bars,
 * clamped at the track end with a `›` when the estimate exceeds the scale. Estimates are never in a total, so the
 * bar says "not part of the sum" by its outline alone.
 */
export function GhostBar({ usd, scale, track = 104, tip }: GhostBarProps) {
  // A zero estimate still draws its marker: the outline is the row's position, not a cost (QRY-30a note, ≈$0).
  // FALLBACK-OK: QRY-43a/QRY-30a (a tool with no carry, or an event with no estimate, draws no ghost)
  if (usd === null) return <span className="flex shrink-0 items-center justify-end" style={{ width: track }} aria-hidden="true" />
  const w = costBarWidth(usd, scale, track)
  const clip = scale > 0 && usd > scale
  return (
    <Tooltip content={tip}>
      <span className="flex h-2 shrink-0 items-center justify-end" style={{ width: track }}>
        <span className="flex h-2 items-center justify-end overflow-hidden rounded-[2px] border border-dashed border-edge" style={{ width: Math.max(w, 2) }}>
          {clip ? <span className="fig pl-0.5 text-label leading-none text-ink2">›</span> : null}
        </span>
      </span>
    </Tooltip>
  )
}
