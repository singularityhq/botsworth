import type { CompactionRow, Kinds, ToolRow } from '../../api/types'
import { fmt } from '../../lib/format'
import {
  KINDS, approxMoney, askedCallOf, compactionTitle, compactionWay, kindUsd, kindsTokTotal, kindsTotal, pctText, tipMoney, tokK, type KindKey,
} from './costBar.logic'

/**
 * T1161 (H1): the ONE tooltip content component every cost bar opens — a session, agent, turn or call bar's kind
 * table; a compaction bar's estimate; a tool ghost bar's carry. The shared delayed `Tooltip` renders whatever this
 * returns; only the kind table highlights (the bar passes the segment the pointer rests on).
 */

export type CostTipProps =
  | {
      kind: 'kinds'
      /** The row's name, as the list shows it. */
      label: string
      /** A muted right-side line (a turn's call count); null prints nothing. */
      sub?: string | null
      /** QRY-43: the row's kinds. */
      kinds: Kinds
      /** T1161 (H1): the kind whose bar segment the pointer rests on; its row is highlighted, the others dimmed. */
      hover?: KindKey | null
      /** QRY-30a: the row is the first call after a compaction; its write is labelled fresh. */
      freshCache?: boolean
      /** The parent the muted share line names ("this turn", "the session"). */
      parentName: string
      parentCost: number | null
    }
  | { kind: 'compaction'; row: CompactionRow }
  | { kind: 'tool'; row: ToolRow }

/** The kind table: swatch, kind, tokens, $, share of the row; the total line; the muted share of the parent. */
export function CostTip(p: CostTipProps) {
  if (p.kind === 'compaction') return <CompactionTip row={p.row} />
  if (p.kind === 'tool') return <ToolTipInfo row={p.row} />
  return <KindsTip {...p} />
}

/** One key–value line of the compaction and tool tooltips: muted key left, mono value right. */
function TipLine({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <>
      <span className="text-ink3">{k}</span>
      <span className="text-right fig text-ink2">{v}</span>
    </>
  )
}

/** Tokens in a tooltip: `—` when the wire carries null (QRY-43 null kinds), else the SYS count format. */
function fmtTokens(v: number | null): string {
  return v === null ? '—' : fmt.count(Math.round(v)) // FALLBACK-OK: QRY-43 (a kind with null tokens prints —)
}

function KindsTip({ label, sub, kinds, hover = null, freshCache = false, parentName, parentCost }: Extract<CostTipProps, { kind: 'kinds' }>) {
  const total = kindsTotal(kinds)
  const share = total !== null && parentCost !== null && parentCost > 0 ? total / parentCost : null
  return (
    <div className="w-72">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium text-ink1">{label}</span>
        {sub ? <span className="shrink-0 text-label text-ink3">{sub}</span> : null}
      </div>
      <div className="mt-2 grid items-center gap-x-2 gap-y-1 text-label" style={{ gridTemplateColumns: '8px minmax(0,1fr) 62px 76px 44px' }}>
        <span />
        <span className="text-ink3">kind</span>
        <span className="text-right text-ink3">tokens</span>
        <span className="text-right text-ink3">$</span>
        <span className="text-right text-ink3">of row</span>
        {KINDS.map((k) => (
          <KindsRow
            key={k.key}
            color={k.color}
            label={k.key === 'new' && freshCache ? 'new · fresh cache after compaction' : k.label}
            tok={kinds[k.key].tok}
            usd={kindUsd(kinds, k.key)}
            share={total !== null && total > 0 ? kindUsd(kinds, k.key) / total : 0}
            state={hover === null ? 'plain' : hover === k.key ? 'highlighted' : 'dimmed'}
          />
        ))}
      </div>
      <div className="mt-1 grid items-center gap-x-2 border-t border-rule-soft pt-1 text-label" style={{ gridTemplateColumns: '8px minmax(0,1fr) 62px 76px 44px' }}>
        <span />
        <span className="text-ink2">total</span>
        <span className="text-right fig text-ink1">{fmtTokens(kindsTokTotal(kinds))}</span>
        <span className="text-right fig text-ink1">{tipMoney(total)}</span>
        <span className="text-right fig text-ink1">100%</span>
      </div>
      <div className="mt-1.5 text-label text-ink3">
        {share === null ? `the share of ${parentName} is not known` : `this row is ${pctText(share)} of ${parentName}`}
      </div>
    </div>
  )
}

function KindsRow({ color, label, tok, usd, share, state }: { color: string; label: string; tok: number | null; usd: number; share: number; state: 'plain' | 'highlighted' | 'dimmed' }) {
  const ink = state === 'highlighted' ? 'text-ink1 font-medium' : 'text-ink2'
  const dim = state === 'dimmed' ? 'opacity-40' : ''
  return (
    <>
      <i className={`block h-2 w-2 rounded-[1px] ${dim}`} style={{ background: color }} />
      <span className={`truncate ${ink} ${dim}`}>{label}</span>
      <span className={`text-right fig ${ink} ${dim}`}>{fmtTokens(tok)}</span>
      <span className={`text-right fig text-money ${dim}`}>{tipMoney(usd)}</span>
      <span className={`text-right fig ${ink} ${dim}`}>{pctText(share)}</span>
    </>
  )
}

/** The compaction bar's tooltip: the way as words, the context it cut, what the next call re-read and wrote, ≈ outside totals. */
function CompactionTip({ row }: { row: CompactionRow }) {
  return (
    <div className="w-72">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium text-ink1">{compactionTitle(row.trigger)}</span>
        <span className="shrink-0 text-label text-ink3">{approxMoney(row.cost_est_usd)}</span>
      </div>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-label">
        <TipLine k="way" v={compactionWay(row.way)} />
        <TipLine k="context" v={`${tokK(row.pre_tokens)} → ${tokK(row.post_tokens)}`} />
        {row.duration_ms !== null ? <TipLine k="duration" v={fmt.dur(row.duration_ms)} /> : null}
        {row.read_before !== null ? <TipLine k="call before re-read" v={fmtTokens(row.read_before)} /> : null}
        {row.read_after !== null || row.write_after !== null ? (
          <TipLine k="call after" v={`${fmtTokens(row.read_after)} re-read · ${fmtTokens(row.write_after)} wrote`} />
        ) : null}
      </div>
      <div className="mt-1.5 text-label text-ink3">
        ≈ outside the totals{row.way === 'note' ? ' · no model call in the log' : ' · estimated from the context it re-read'}
      </div>
    </div>
  )
}

/** The tool ghost bar's tooltip: asked, result, re-read later with the tick strip, total — all ≈, outside the totals. */
function ToolTipInfo({ row }: { row: ToolRow }) {
  const c = row.carry
  if (c === null) {
    return <div className="w-72 text-label text-ink3">No carry estimate: the thread has no next call, or the store holds no text sizes (QRY-43a).</div>
  }
  const asked = askedCallOf(c.read_first_call)
  const reread =
    c.reads > 0 && c.read_first_call !== null && c.read_last_call !== null
      ? `re-read later · ${c.reads} ${c.reads === 1 ? 'call' : 'calls'} (${c.read_first_call}–${c.read_last_call})`
      : 're-read later · none'
  return (
    <div className="w-72">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium text-ink1">{row.tool_name ?? row.verb /* FALLBACK-OK: TRN-32 (a tool row with no tool name is called by its verb) */}</span>
        <span className="shrink-0 text-label text-ink3">{asked === null ? 'this call' : `asked in call ${asked}`}</span>
      </div>
      <div className="mt-2">
        <ReReadStrip reads={c.reads} />
        <div className="mt-1 text-label text-ink3">amber: asked · purple: result · green: one tick per later call that re-read it</div>
      </div>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-label">
        <TipLine k={asked === null ? 'asked' : `asked, call ${asked}`} v={`≈ ${fmtTokens(c.request_tok)} tok · ≈ ${tipMoney(c.request_usd)}`} />
        <TipLine k={asked === null ? 'result' : `result, call ${asked + 1}`} v={`≈ ${fmtTokens(c.result_tok)} tok · ≈ ${tipMoney(c.result_usd)}`} />
        <TipLine k={reread} v={`≈ ${tipMoney(c.reread_usd)}`} />
      </div>
      <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-rule-soft pt-1 text-label">
        <TipLine k="total" v={`≈ ${tipMoney(c.total_usd)}`} />
      </div>
      <div className="mt-1.5 text-label text-ink3">≈ outside the totals: a tool's text across later calls, estimated from characters of the log text.</div>
    </div>
  )
}

/** The re-read strip: an amber tick (asked), a purple tick (result), then one green tick per re-reading call, 120 px at most. */
function ReReadStrip({ reads }: { reads: number }) {
  const few = reads + 2 <= 24
  return (
    <span className={`flex h-2 items-stretch gap-px ${few ? '' : 'w-[120px]'}`} aria-hidden="true">
      <i className="block w-[3px] flex-none" style={{ background: 'var(--cost-part-out)' }} />
      <i className="block w-[3px] flex-none" style={{ background: 'var(--cost-part-cache-write)' }} />
      {Array.from({ length: reads }, (_, i) => (
        <i key={i} className={`block min-w-0 ${few ? 'w-[3px] flex-none' : 'flex-1'}`} style={{ background: 'var(--cost-part-cache-read)' }} />
      ))}
    </span>
  )
}
