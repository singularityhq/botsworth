// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Kinds, ToolRow } from '../../api/types'
import { CostTip } from './CostTip'

afterEach(cleanup)

const kinds = (r: [number, number], n: [number, number], w: [number, number]): Kinds =>
  ({ reread: { tok: r[0], usd: r[1] }, new: { tok: n[0], usd: n[1] }, wrote: { tok: w[0], usd: w[1] } })

describe('T1161 CostTip: the kind table (H1)', () => {
  const k = kinds([102909, 0.020582], [1045, 0.008344], [615, 0.0123])
  it('sums the kind rows exactly to the total line', () => {
    render(<CostTip kind="kinds" label="Turn 14" sub="1 call" kinds={k} parentName="main thread" parentCost={33.13} />)
    const money = screen.getAllByText(/^\$[0-9.]+$/).map((el) => Number(el.textContent!.slice(1)))
    // four $ cells: three kind rows plus the total
    expect(money).toHaveLength(4)
    const [reread, newK, wrote, total] = money
    expect(reread + newK + wrote).toBeCloseTo(total, 9)
    expect(total).toBeCloseTo(0.041226, 9)
    // the tokens column sums the same way
    const toks = screen.getAllByText(/^\d[\d,]*$/).map((el) => Number(el.textContent!.replace(/,/g, '')))
    expect(toks[0] + toks[1] + toks[2]).toBe(toks[3])
  })

  it('prints every kind row as swatch, kind, tokens, $ and % of row, and the share of the parent', () => {
    render(<CostTip kind="kinds" label="Turn 14" sub="1 call" kinds={k} parentName="main thread" parentCost={34.1} />)
    expect(screen.getByText('re-read')).toBeTruthy()
    expect(screen.getByText('new')).toBeTruthy()
    expect(screen.getByText('wrote')).toBeTruthy()
    expect(screen.getByText('total')).toBeTruthy()
    expect(screen.getByText('this row is 0.12% of main thread')).toBeTruthy()
  })

  it('labels the write of the first call after a compaction fresh (QRY-30a)', () => {
    render(<CostTip kind="kinds" label="Call 1" kinds={k} freshCache parentName="this turn" parentCost={2} />)
    expect(screen.getByText('new · fresh cache after compaction')).toBeTruthy()
  })
})

describe('T1161 CostTip: the compaction bar (C2)', () => {
  it('words the way, the context cut and the ≈ estimate outside totals', () => {
    render(
      <CostTip
        kind="compaction"
        row={{
          type: 'compaction', id: 'c1', trigger: 'manual', pre_tokens: 223953, post_tokens: 1994, duration_ms: 487, ts_ms: 1,
          way: 'note', cost_est_usd: 0, read_before: 221593, read_after: 17086, write_after: 6699,
        }}
      />,
    )
    expect(screen.getByText('Compaction (manual)')).toBeTruthy()
    expect(screen.getByText('≈$0')).toBeTruthy()
    expect(screen.getByText('plugin reload, no model call')).toBeTruthy()
    expect(screen.getByText('224k → 2k')).toBeTruthy()
    expect(screen.getByText(/outside the totals/)).toBeTruthy()
  })
})

describe('T1161 CostTip: the tool ghost bar', () => {
  const tool = (carry: ToolRow['carry']): ToolRow =>
    ({ type: 'tool', id: 't1', depth: 0, step_id: null, tool_name: 'Skill', verb: 'run', summary: '', target: '', command: null, command_src: null,
      file_path: null, start_ms: 0, end_ms: 1, dur_ms: 1, time_prov: 'present', status: null, failed: false, exit_code: 0, is_error: false,
      interrupted: false, skill_load: null, skill_via: null, user_wait: null, max_silence_ms: null, result_bytes: null, src: 'src://x', carry })

  it('shows asked, result, the re-read range and the total, all ≈', () => {
    render(
      <CostTip
        kind="tool"
        row={tool({
          request_tok: 40.4, request_usd: 0.001131, result_tok: 6430.5, result_usd: 0.051444, reads: 52,
          read_first_call: 6, read_last_call: 57, reread_usd: 0.067297, total_usd: 0.119872,
        })}
      />,
    )
    expect(screen.getByText('asked in call 4')).toBeTruthy()
    expect(screen.getByText('asked, call 4')).toBeTruthy()
    expect(screen.getByText('result, call 5')).toBeTruthy()
    expect(screen.getByText('re-read later · 52 calls (6–57)')).toBeTruthy()
    expect(screen.getAllByText('total')).toHaveLength(1)
    expect(screen.getByText('≈ $0.119872')).toBeTruthy()
    expect(screen.getByText(/outside the totals/)).toBeTruthy()
  })

  it('says why there is no estimate when the carry is null (QRY-43a)', () => {
    render(<CostTip kind="tool" row={tool(null)} />)
    expect(screen.getByText(/No carry estimate/)).toBeTruthy()
  })
})
