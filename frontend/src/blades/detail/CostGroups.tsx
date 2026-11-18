import { useState } from 'react'
import type { CostKinds } from '../../api/types'
import { fmt } from '../../lib/format'
import { FRESH_CACHE, costBarWidth, tipMoney } from '../shared/costBar.logic'
import { formula, groupsOf, groupsSum, type CostGroup, type GroupItem } from './costGroups.logic'
import { PointerLine } from './parts'

/** S1: one grid for the group headers and their parts — label, share track, tokens, $, share of the call. */
const TRACK = 72
const GRID = `minmax(0,1fr) ${TRACK}px 76px 96px 56px`

export interface CostGroupsProps {
  /** QRY-43b: the call's kinds and their named parts. */
  kinds: CostKinds
  /** The call's `cost_usd`; the groups sum to it (QRY-43). */
  callUsd: number | null
  /** QRY-30a: the first call after a compaction writes a fresh cache — the `new` group says so. */
  freshCache: boolean
  /** QRY-43b `usage_src`: the call's raw assistant record, shown under an exact part's formula. */
  usageSrc: string
  /** DET-5: open a tool row by its op id, as the turn list navigates. */
  onOpenRow: (op: string) => void
  /** The turn's name of a tool op; null when the tool row is outside the loaded rows. */
  toolName: (op: string) => string | null
  /** T1148: the cache-write tier split ("1 h 21.3k"), shown with the `new` group; null when no tier wrote. */
  tiers?: string | null
}

/**
 * T1161 (QRY-43b): the call's cost in three groups — re-read, new, wrote — in the kind colours, each with its named
 * parts on a shared grid. Every $ toggles the formula behind it (`tokens × rate per M = $`); an exact part adds the raw
 * log record, an estimated part says how it was estimated. A tool part opens its tool row. The groups sum exactly to
 * the call's cost; a call with no priced kind (a reported-only total) draws no groups and keeps its total in the hero.
 */
export function CostGroups({ kinds, callUsd, freshCache, usageSrc, onOpenRow, toolName, tiers = null }: CostGroupsProps) {
  // One formula open at a time: the header and the parts share one key space.
  const [openKey, setOpenKey] = useState<string | null>(null)
  const groups = groupsOf(kinds, callUsd, toolName, { afterCompaction: freshCache })
  if (groups.length === 0) return null
  // QRY-43: a priced call always carries its cost; the groups are its parts.
  if (callUsd === null) throw new Error('cost groups on a call with no cost_usd')
  const total = groupsSum(groups)
  const toggle = (key: string) => setOpenKey((cur) => (cur === key ? null : key))
  return (
    <section aria-label="Cost by part" className="flex flex-col gap-3">
      <p className="text-ink3">
        <span className="fig text-ink2">{tipMoney(total)}</span>
        {groups.map((g, i) => (
          <span key={g.key}>
            {i === 0 ? ' = ' : ' + '}{g.label} <span className="fig text-ink2">{tipMoney(g.usd)}</span>
          </span>
        ))}
      </p>
      <div className="flex flex-col gap-4">
        {groups.map((g) => (
          <Group
            key={g.key}
            group={g}
            whole={callUsd}
            fresh={g.key === 'new' && freshCache}
            tiers={g.key === 'new' ? tiers : null}
            usageSrc={usageSrc}
            openKey={openKey}
            onToggle={toggle}
            onOpenRow={onOpenRow}
          />
        ))}
      </div>
    </section>
  )
}

function Group({
  group: g, whole, fresh, tiers, usageSrc, openKey, onToggle, onOpenRow,
}: {
  group: CostGroup
  whole: number
  fresh: boolean
  tiers: string | null
  usageSrc: string
  openKey: string | null
  onToggle: (key: string) => void
  onOpenRow: (op: string) => void
}) {
  const headKey = `g:${g.key}`
  const notes = [fresh ? FRESH_CACHE : null, tiers === null ? null : `cache write ${tiers}`].filter((n): n is string => n !== null)
  return (
    <div className="grid items-center gap-x-3 gap-y-1" style={{ gridTemplateColumns: GRID }}>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="inline-block h-2 w-2 shrink-0 rounded-chip" style={{ background: g.color }} aria-hidden="true" />
        <span className="truncate font-medium text-ink1">{g.label}</span>
      </span>
      <span aria-hidden="true" />
      <span className="fig whitespace-nowrap text-right text-ink3">{g.tok === null ? '—' : `${fmt.tokens(g.tok)} tok`}</span>
      <span className="flex justify-end">
        <MoneyFigure open={openKey === headKey} onClick={() => onToggle(headKey)} label={`${g.label} total: how this number was made`}>
          {tipMoney(g.usd)}
        </MoneyFigure>
      </span>
      <span className="fig text-right text-ink3" title="share of this call">
        {g.shareText ?? '—' /* FALLBACK-OK: SYS-29 (a call with no whole to take a share of shows no percent) */}
      </span>
      {notes.length > 0 ? <p className="col-span-5 text-label text-ink3">{notes.join(' · ')}</p> : null}
      {openKey === headKey ? (
        <div className="col-span-5">
          <HowMade text={formula(g.tok, g.rate, g.usd)} src={g.singleExact ? usageSrc : undefined} />
        </div>
      ) : null}
      {g.items.map((it, i) => (
        <Item
          key={`${it.label_key}-${i}`}
          item={it}
          color={g.color}
          whole={whole}
          usageSrc={usageSrc}
          open={openKey === `i:${g.key}:${i}`}
          onToggle={() => onToggle(`i:${g.key}:${i}`)}
          onOpenRow={onOpenRow}
        />
      ))}
    </div>
  )
}

function Item({
  item: it, color, whole, usageSrc, open, onToggle, onOpenRow,
}: {
  item: GroupItem
  color: string
  whole: number
  usageSrc: string
  open: boolean
  onToggle: () => void
  onOpenRow: (op: string) => void
}) {
  const op = it.op ?? null // QRY-43b: the API sends `op: null` for every part that is not a tool
  return (
    <>
      {op !== null ? (
        <button
          type="button"
          onClick={() => onOpenRow(op)}
          title={`Open ${it.name}`}
          className="min-w-0 truncate text-left text-struct transition-colors duration-150 hover:underline"
        >
          {it.name}
        </button>
      ) : (
        <span className="min-w-0 truncate text-ink2">{it.name}</span>
      )}
      <span className="h-1.5 overflow-hidden rounded-[2px] bg-rule-soft" aria-hidden="true">
        <span
          className={`block h-1.5 rounded-[2px] ${it.estimated ? 'opacity-60' : ''}`}
          style={{ width: costBarWidth(it.usd, whole, TRACK), background: color }}
        />
      </span>
      <span className="fig text-right text-ink3">{fmt.tokens(it.tok)}</span>
      <span className="flex justify-end">
        <MoneyFigure open={open} onClick={onToggle} label={`${it.name}: how this number was made`}>
          {it.estimated ? <span className="text-ink3">≈</span> : null}
          {tipMoney(it.usd)}
        </MoneyFigure>
      </span>
      <span />
      {it.note !== null ? <p className="col-span-5 text-label text-ink3">{it.note}</p> : null}
      {open ? (
        <div className="col-span-5">
          <HowMade text={formula(it.tok, it.rate, it.usd)} src={it.estimated ? undefined : usageSrc} note={it.estimated ? it.estimateNote : undefined} />
        </div>
      ) : null}
    </>
  )
}

/** A $ figure that opens its formula; the underline and the `aria-expanded` state carry the affordance. */
function MoneyFigure({ open, onClick, label, children }: { open: boolean; onClick: () => void; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      onClick={onClick}
      className="fig hit-24 rounded-chip text-right text-money underline-offset-2 transition-colors duration-150 hover:underline"
    >
      {children}
    </button>
  )
}

/** DET-65, QRY-43b: the formula, then the raw record (an exact part) or how it was estimated (an estimated part). */
function HowMade({ text, src, note }: { text: string; src?: string; note?: string }) {
  return (
    <div className="flex flex-col gap-1 border-l border-rule pl-3 text-ink3">
      <span className="fig text-ink2">{text}</span>
      {src !== undefined ? <PointerLine src={src} /> : null}
      {note !== undefined ? <span>{note}</span> : null}
    </div>
  )
}
