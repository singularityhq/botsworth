import type { AgentTotal, Kinds } from '../../api/types'
import { fmt } from '../../lib/format'
import { Money, Tokens } from '../../ui/figures'
import { Icon } from '../../ui/Icon'
import { Tooltip } from '../../ui/Tooltip'
import { CostBar } from '../shared/CostBar'
import { CostTip } from '../shared/CostTip'
import { KINDS, kindsTotal } from '../shared/costBar.logic'

const GRID = 'minmax(0,1fr) 48px 56px 104px 72px'

interface AgentsSectionProps {
  /** QRY-29a: the session's agents, main thread first, then each engagement in start order. */
  agents: readonly AgentTotal[]
  /** QRY-43: the session's own kinds — the total row's bar. */
  sessionKinds: Kinds
  /** The session's cost; Σ agent $ equals it (QRY-29a). Null while the session loads. */
  sessionCost: number | null
  /** T1161 (A3): open an agent's blade beside the turn that spawned it. `turnOp` is `spawned_by.turn` (QRY-29a). */
  onOpenAgent: (op: string, turnOp: string) => void
}

/** QRY-29a: the exact agent costs sum to the session's cost, but each row prints its own cents — true when the shown cents miss the shown total, compared in whole cents; a null cost counts 0. */
function rowsMissTotal(agents: readonly AgentTotal[], sumCost: number): boolean {
  const rowsCents = agents.reduce((s, a) => s + Math.round((a.cost_usd ?? 0) * 100), 0) // FALLBACK-OK: QRY-11 (an agent with no owned llm_call has no cost; it counts as 0 in the sum)
  return rowsCents !== Math.round(sumCost * 100)
}

/**
 * T1161 (A3, QRY-29a): the Agents section above the turn list — the main thread first, then each subagent
 * engagement: calls, tokens, its cost bar (S-b, against the largest agent) and its $. A click opens that agent's
 * existing view. The total row is the session: Σ agent $ equals the session's cost, with a full-width bar.
 * Each row prints its own cents (QRY-29a: the exact values add up; the display rounds), so when the shown cents
 * miss the shown total every row carries the ≈ mark, its exact value in the tooltip; the total never does.
 */
export function AgentsSection({ agents, sessionKinds, sessionCost, onOpenAgent }: AgentsSectionProps) {
  if (agents.length === 0) return null
  // FALLBACK-OK: QRY-11 (an agent with no owned llm_call has no cost; it counts as 0 in the scale and the sum)
  const scale = Math.max(0, ...agents.map((a) => a.cost_usd ?? 0))
  const sumCost = agents.reduce((s, a) => s + (a.cost_usd ?? 0), 0)
  const sumCalls = agents.reduce((s, a) => s + a.calls, 0)
  const sumTokens = tokTotalOf(agents)
  const approx = rowsMissTotal(agents, sumCost)
  return (
    <section aria-label="Agents of the session" className="shrink-0 border-b border-hair py-2">
      <div className="grid items-center gap-x-3 px-4 text-label text-ink3" style={{ gridTemplateColumns: GRID, height: 24 }}>
        <span>Agents</span>
        <span className="text-right">calls</span>
        <span className="text-right">tokens</span>
        <span />
        <span className="text-right">cost</span>
      </div>
      {agents.map((a) => {
        const spawn = a.spawned_by
        // FALLBACK-OK: QRY-29a (API-20 lists spawned_by.turn: null; with no turn to open beside it the row is passive)
        const onOpen = spawn === null || spawn.turn === null ? null : () => onOpenAgent(a.op, spawn.turn!)
        return <AgentLine key={a.op} agent={a} scale={scale} sessionCost={sessionCost} approx={approx} onOpen={onOpen} />
      })}
      <div className="mt-1 grid items-center gap-x-3 border-t border-hair px-4" style={{ gridTemplateColumns: GRID, height: 32 }}>
        <span className="truncate font-medium text-ink1">session</span>
        <span className="text-right fig text-ink3">{fmt.count(sumCalls)}</span>
        <span className="flex justify-end"><Tokens value={sumTokens} ink="ink3" /></span>
        <CostBar kinds={sessionKinds} scale={kindsTotal(sessionKinds) ?? scale /* FALLBACK-OK: QRY-43 (the session's kinds are null when no call has parts; the total bar keeps the agents' scale) */} tip={(hover) => <CostTip kind="kinds" label="session" kinds={sessionKinds} hover={hover} parentName="the session" parentCost={sessionCost} />} />
        <span className="flex items-center justify-end"><Money value={sumCost} weight={500} /></span>
      </div>
    </section>
  )
}

function AgentLine({ agent, scale, sessionCost, approx, onOpen }: { agent: AgentTotal; scale: number; sessionCost: number | null; approx: boolean; onOpen: (() => void) | null }) {
  const tokens = (agent.kinds.reread.tok ?? 0) + (agent.kinds.new.tok ?? 0) + (agent.kinds.wrote.tok ?? 0) // FALLBACK-OK: QRY-43 (a reported-only agent has no kind tokens; it shows 0)
  const name = agent.spawned_by === null ? 'main thread' : `${agent.name}${agent.agent_type !== null && agent.agent_type !== agent.name ? ` · ${agent.agent_type}` : ''}`
  const row = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <Icon name={agent.spawned_by === null ? 'user-round' : 'bot'} tone="quiet" />
        <span className="truncate text-ink1">{name}</span>
      </span>
      <span className="text-right fig text-ink3">{fmt.count(agent.calls)}</span>
      <span className="flex justify-end"><Tokens value={tokens} ink="ink3" /></span>
      <CostBar
        kinds={agent.kinds}
        scale={scale}
        tip={(hover) => <CostTip kind="kinds" label={name} sub={`${fmt.count(agent.calls)} calls`} kinds={agent.kinds} hover={hover} parentName="the session" parentCost={sessionCost} />}
      />
      <span className="flex items-center justify-end">
        {approx && agent.cost_usd !== null ? (
          <Tooltip content={`$${agent.cost_usd.toFixed(6)}`}>
            <span className="fig text-ink3">≈</span>
          </Tooltip>
        ) : null}
        <Money value={agent.cost_usd} weight={400} />
      </span>
    </>
  )
  if (onOpen === null) {
    return (
      <div className="grid items-center gap-x-3 px-4" style={{ gridTemplateColumns: GRID, height: 32 }}>
        {row}
      </div>
    )
  }
  return (
    <button type="button" className="grid w-full cursor-pointer items-center gap-x-3 px-4 text-left transition-colors duration-150 hover:bg-l3" style={{ gridTemplateColumns: GRID, height: 32 }} onClick={onOpen} title={`Open ${name}`}>
      {row}
    </button>
  )
}

/** Σ agent tokens; null when no agent carries kind tokens (QRY-43). */
function tokTotalOf(agents: readonly AgentTotal[]): number | null {
  let sum: number | null = null
  for (const a of agents) {
    let own: number | null = null
    for (const k of KINDS) {
      const tok = a.kinds[k.key].tok
      if (tok !== null) own = (own ?? 0) + tok // FALLBACK-OK: QRY-43 (an agent with no kind tokens sums the ones it has)
    }
    if (own !== null) sum = (sum ?? 0) + own // FALLBACK-OK: QRY-43 (an agent with no kind tokens adds nothing)
  }
  return sum
}
