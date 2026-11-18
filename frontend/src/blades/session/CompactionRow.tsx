import { Icon } from '../../ui/Icon'
import { FigureCell, Row } from '../../ui/Row'
import { GhostBar } from '../shared/CostBar'
import { CostTip } from '../shared/CostTip'
import { approxMoney, compactionTitle, compactionWay, tokK } from '../shared/costBar.logic'
import { GRID_GAP, GRID_PAD, type ColumnId, type CompactionEntry } from './turnList.logic'
import { WhenStack, type RowShared } from './TurnRow'

interface CompactionRowProps extends RowShared {
  entry: CompactionEntry
  prevStartMs: number | null
  /** S-b: the largest turn cost in this list; the outline bar shares the solid bars' scale. */
  maxCost: number
}

/**
 * T1161 (C2, QRY-30a): a compaction between turns — its own row, `Compaction (manual|auto)`, the way as words, the
 * context it cut, a dashed outline bar on the list's scale and the ≈ estimate in the muted tool style. Never in a
 * total, never a cursor stop, nothing to open: the row is passive and its tooltip carries the detail.
 */
export function CompactionRowView({ entry, prevStartMs, maxCost, tz, singleDay, columns }: CompactionRowProps) {
  const r = entry.row
  const has = (id: ColumnId) => columns.ids.includes(id)
  return (
    <Row
      columns={columns.template}
      data-compaction-key={entry.key}
      tabIndex={-1}
      title={`${compactionTitle(r.trigger)} · context ${tokK(r.pre_tokens)} → ${tokK(r.post_tokens)} · ${compactionWay(r.way)}`}
      className="bg-l2"
      style={{ columnGap: GRID_GAP, padding: GRID_PAD }}
    >
      <WhenStack startMs={r.ts_ms} prevStartMs={prevStartMs} tz={tz} singleDay={singleDay} />
      {has('kind') ? <Icon name="list-collapse" tone="quiet" /> : null}
      {/* The flags slot is empty, so the name runs across it (more room for the context line). */}
      <span className="flex min-w-0 items-baseline gap-2 whitespace-nowrap" style={has('flags') ? { gridColumn: 'span 2' } : undefined}>
        <span className="shrink-0 font-medium text-ink2">{compactionTitle(r.trigger)}</span>
        <span className="shrink-0 text-ink3">{compactionWay(r.way)}</span>
        <span className="truncate text-ink3">
          context {tokK(r.pre_tokens)} → {tokK(r.post_tokens)}
        </span>
      </span>
      {has('bar') ? <GhostBar usd={r.cost_est_usd} scale={maxCost} tip={<CostTip kind="compaction" row={r} />} /> : null}
      {has('cost') ? (
        <FigureCell>
          <span className="fig whitespace-nowrap text-ink3">{approxMoney(r.cost_est_usd)}</span>
        </FigureCell>
      ) : null}
      {has('wall') ? <span /> : null}
      {has('waiting') ? <span /> : null}
      {has('tokens') ? <span /> : null}
      {has('go') ? <span /> : null}
    </Row>
  )
}
