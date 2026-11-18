// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CostKinds } from '../../api/types'
import { CostGroups } from './CostGroups'

afterEach(cleanup)

/** `B/samples/cost_kinds_call4.json`: turn 1's call 4 (the team-lead Skill load) of the check session. */
const CALL4: CostKinds = {
  reread: {
    tok: 17086, usd: 0.0034172000000000004, rate_usd_per_mtok: 0.2,
    items: [{ label_key: 'reread', tok: 17086, usd: 0.0034172000000000004, estimated: false, op: null }],
  },
  new: {
    tok: 21314, usd: 0.17050400000000002, rate_usd_per_mtok: 7.999624659847988,
    items: [
      { label_key: 'input', tok: 2, usd: 8e-6, estimated: false, op: null },
      { label_key: 'remainder', tok: 21312, usd: 0.170496, estimated: true, op: null },
    ],
  },
  wrote: {
    tok: 219, usd: 0.00438, rate_usd_per_mtok: 20,
    items: [
      { label_key: 'thinking', tok: 19, usd: 0.00038, estimated: false, op: null },
      { label_key: 'tool_request', tok: 200.00000000000003, usd: 0.004000000000000001, estimated: true, op: 'toolu_01' },
    ],
  },
}
const NONE: CostKinds = {
  reread: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
  new: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
  wrote: { tok: null, usd: null, rate_usd_per_mtok: null, items: [] },
}

const base = {
  callUsd: 0.1783012,
  freshCache: false,
  usageSrc: 'src://usage',
  onOpenRow: vi.fn(),
  toolName: (op: string) => (op === 'toolu_01' ? 'Skill team-lead' : null),
}

describe('T1161 cost groups (G4-1, G4-5)', () => {
  it('draws the three groups in the kind colours, with the call total as their sum', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} />)
    const region = ui.getByRole('region', { name: 'Cost by part' })
    expect(within(region).getByText('$0.178301')).toBeTruthy()
    expect(region.textContent).toContain('$0.178301 = re-read $0.003417 + new $0.170504 + wrote $0.004380')
    expect(within(region).getAllByText('2% of this call')).toHaveLength(2)
    expect(within(region).getByText('96% of this call')).toBeTruthy()
    const styles = Array.from(region.querySelectorAll('[style]')).map((e) => e.getAttribute('style') ?? '').join(' ')
    expect(styles).toContain('var(--cost-part-cache-read)')
    expect(styles).toContain('var(--cost-part-cache-write)')
    expect(styles).toContain('var(--cost-part-out)')
  })

  it('marks each estimated part once and names a tool part after its tool', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} />)
    const region = ui.getByRole('region', { name: 'Cost by part' })
    expect(within(region).getAllByText('≈')).toHaveLength(2)
    expect(within(region).getByRole('button', { name: 'Tool request · Skill team-lead' })).toBeTruthy()
  })

  it('draws a plain label, not a link, for a part whose op is null (QRY-43b)', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} />)
    const region = ui.getByRole('region', { name: 'Cost by part' })
    // The real API sends `"op": null` for every part that is not a tool: no link, no dead click.
    for (const name of ['Re-read', 'Uncached input', 'Everything else', 'Thinking']) {
      expect(within(region).queryByRole('button', { name })).toBeNull()
      expect(within(region).getByText(name).className).not.toContain('text-struct')
    }
    // Only a tool part is a link, and it keeps the tool's name.
    expect(within(region).getByRole('button', { name: 'Tool request · Skill team-lead' }).className).toContain('text-struct')
  })

  it('draws no groups for a reported-total-only provider (omp)', () => {
    const ui = render(<CostGroups {...base} kinds={NONE} />)
    expect(ui.queryByRole('region', { name: 'Cost by part' })).toBeNull()
  })
})

describe('T1161 how a number was made (G4-2)', () => {
  it('opens one formula at a time: an exact part adds the raw record, an estimated part its note', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} />)
    const region = ui.getByRole('region', { name: 'Cost by part' })
    fireEvent.click(within(region).getByRole('button', { name: 'Thinking: how this number was made' }))
    expect(within(region).getByText('19 × $20 per M = $0.000380')).toBeTruthy()
    expect(within(region).getByText('src://usage')).toBeTruthy()

    fireEvent.click(within(region).getByRole('button', { name: 'Everything else: how this number was made' }))
    expect(within(region).getByText('21,312 × $8 per M = $0.170496')).toBeTruthy()
    expect(within(region).getByText('estimated from characters of the log text')).toBeTruthy()
    expect(within(region).queryByText('src://usage')).toBeNull()
    expect(within(region).queryByText('19 × $20 per M = $0.000380')).toBeNull()
  })

  it('gives a group header its own formula at the kind rate', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} />)
    const region = ui.getByRole('region', { name: 'Cost by part' })
    fireEvent.click(within(region).getByRole('button', { name: 'wrote total: how this number was made' }))
    expect(within(region).getByText('219 × $20 per M = $0.004380')).toBeTruthy()
  })
})

describe('T1161 fresh cache (G4-4)', () => {
  it('says the first call after a compaction wrote a fresh cache', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} freshCache />)
    expect(ui.getByText(/fresh cache after compaction/)).toBeTruthy()
  })

  it('leaves the note off every other call', () => {
    const ui = render(<CostGroups {...base} kinds={CALL4} />)
    expect(ui.queryByText(/fresh cache after compaction/)).toBeNull()
  })
})
