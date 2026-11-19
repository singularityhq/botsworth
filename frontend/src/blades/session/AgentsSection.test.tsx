// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentTotal, Kinds } from '../../api/types'
import { AgentsSection } from './AgentsSection'

afterEach(cleanup)

const kinds = (r: number, n: number, w: number): Kinds => ({ reread: { tok: 100, usd: r }, new: { tok: 10, usd: n }, wrote: { tok: 5, usd: w } })

const agent = (op: string, name: string, cost: number, spawned: boolean): AgentTotal => ({
  op, name, agent_type: name, model: 'claude-opus-5-5', calls: 3, cost_usd: cost, kinds: kinds(1, 0.5, 0.25),
  spawned_by: spawned ? { call: 's/tool/c1', turn: 's/turn/1' } : null,
})

describe('T1161 AgentsSection (A3, QRY-29a)', () => {
  const agents = [agent('s/main', 'main thread', 33.13, false), agent('s/eng/1#0', 'clerk', 0.14, true)]

  it('lists the main thread first, then the subagents, with calls, tokens and cost', () => {
    render(<AgentsSection agents={agents} sessionKinds={kinds(14.6, 10.1, 9.0)} sessionCost={33.27} onOpenAgent={() => {}} />)
    const names = screen.getAllByText(/main thread|clerk/).map((el) => el.textContent)
    expect(names[0]).toBe('main thread')
    expect(names[1]).toBe('clerk')
    expect(screen.getAllByText('3')).toHaveLength(2) // one per agent line; the total row sums them
  })

  it('shows Σ agent $ as the session total, on the full-width total bar', () => {
    render(<AgentsSection agents={agents} sessionKinds={kinds(14.6, 10.1, 9.0)} sessionCost={33.27} onOpenAgent={() => {}} />)
    expect(screen.getByText('$33.27')).toBeTruthy() // 33.13 + 0.14, the sum of the rows shown
    expect(screen.getByText('session')).toBeTruthy()
  })

  it('opens the agent view on a subagent click, with its spawning turn; the main thread row is passive', () => {
    const onOpen = vi.fn()
    render(<AgentsSection agents={agents} sessionKinds={kinds(14.6, 10.1, 9.0)} sessionCost={33.27} onOpenAgent={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: /clerk/ }))
    expect(onOpen).toHaveBeenCalledWith('s/eng/1#0', 's/turn/1')
    expect(screen.queryByRole('button', { name: /main thread/ })).toBeNull()
  })

  it('keeps a subagent with no spawning turn passive (QRY-29a: spawned_by.turn is null)', () => {
    const noTurn: AgentTotal = { ...agent('s/eng/2#0', 'drifter', 0.1, true), spawned_by: { call: 's/tool/c2', turn: null } }
    render(<AgentsSection agents={[agents[0], noTurn]} sessionKinds={kinds(14.6, 10.1, 9.0)} sessionCost={33.23} onOpenAgent={() => {}} />)
    expect(screen.getByText('drifter')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /drifter/ })).toBeNull()
  })
})

describe('T1161: ≈ on agent rows when their rounded cents miss the total (QRY-29a)', () => {
  const offByCents = [
    agent('s/main', 'main thread', 33.1249, false),
    agent('s/eng/1#0', 'clerk', 0.4249, true),
    agent('s/eng/2#0', 'clerk', 0.1449, true),
    agent('s/eng/3#0', 'clerk', 0.0949, true),
  ]

  it('marks every agent row ≈, and never the total, when the cents do not add up', () => {
    render(<AgentsSection agents={offByCents} sessionKinds={kinds(14.6, 10.1, 9.0)} sessionCost={33.7896} onOpenAgent={() => {}} />)
    expect(screen.getAllByText('≈')).toHaveLength(4)
    expect(screen.getByText('$33.12')).toBeTruthy()
    expect(screen.getByText('$33.79')).toBeTruthy() // the total, shown without a mark
  })

  it('marks no row when the rounded cents add up', () => {
    const addsUp = [agent('s/main', 'main thread', 1.1, false), agent('s/eng/1#0', 'clerk', 2.2, true)]
    render(<AgentsSection agents={addsUp} sessionKinds={kinds(1, 0.5, 0.25)} sessionCost={3.3} onOpenAgent={() => {}} />)
    expect(screen.queryByText('≈')).toBeNull()
    expect(screen.getByText('$3.30')).toBeTruthy()
  })

  it('still opens the agent view on a click on an ≈ row', () => {
    const onOpen = vi.fn()
    render(<AgentsSection agents={offByCents} sessionKinds={kinds(14.6, 10.1, 9.0)} sessionCost={33.7896} onOpenAgent={onOpen} />)
    fireEvent.click(screen.getAllByRole('button', { name: /clerk/ })[0]!)
    expect(onOpen).toHaveBeenCalled()
  })
})
