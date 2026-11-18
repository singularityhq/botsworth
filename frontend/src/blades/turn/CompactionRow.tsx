import { CostTip } from '../shared/CostTip'
import { GhostBar } from '../shared/CostBar'
import { approxMoney, compactionTitle, compactionWay, tokK } from '../shared/costBar.logic'
import { Glyph, LedgerFrame, When, type RowEnv } from './rowKit'
import type { RowNode } from './rowList.logic'

/**
 * T1161 (C2, QRY-30a): a compaction between a turn's calls — its own row: `Compaction (manual|auto)`, the way as
 * words, the context it cut, a dashed outline bar on the list's cost scale and the ≈ estimate in the muted tool
 * style. Never in a total; nothing to open (the tooltip carries the detail), so a click on it does nothing.
 */
export function CompactionRowView({ node, env }: { node: RowNode; env: RowEnv }) {
  const r = node.row
  if (r.type !== 'compaction') throw new Error(`CompactionRowView drawn for a ${r.type} row`)
  const wide = env.grid.ids.includes('bar')
  return (
    <LedgerFrame
      env={env}
      node={node}
      title={`${compactionTitle(r.trigger)} · context ${tokK(r.pre_tokens)} → ${tokK(r.post_tokens)} · ${compactionWay(r.way)}`}
      cells={{
        when: <When ms={r.ts_ms} tz={env.tz} />,
        glyph: <Glyph name="list-collapse" />,
        name: (
          <span className="flex min-w-0 flex-col justify-center">
            {/* C2: the title over its own sub-line, so the context is never clipped off the line's end. */}
            <span className="truncate leading-[18px] text-ink2">{compactionTitle(r.trigger)}</span>
            <span className="truncate text-label leading-4 text-ink3">
              context {tokK(r.pre_tokens)} → {tokK(r.post_tokens)} · {compactionWay(r.way)}
            </span>
          </span>
        ),
        bar: wide ? <GhostBar usd={r.cost_est_usd} scale={env.costScale} tip={<CostTip kind="compaction" row={r} />} /> : null,
        cost: <span className="fig whitespace-nowrap text-ink3">{approxMoney(r.cost_est_usd)}</span>,
      }}
    />
  )
}
