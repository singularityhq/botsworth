import { describe, expect, it } from 'vitest'
import type { Kinds } from '../../api/types'
import { KINDS, MIN_BAR_PX, approxMoney, askedCallOf, compactionTitle, compactionWay, costBarWidth, hasKinds, kindsTokTotal, kindsTotal, pctText, tipMoney, tokK } from './costBar.logic'

const kinds = (r: [number | null, number | null] = [null, null], n: [number | null, number | null] = [null, null], w: [number | null, number | null] = [null, null]): Kinds =>
  ({ reread: { tok: r[0], usd: r[1] }, new: { tok: n[0], usd: n[1] }, wrote: { tok: w[0], usd: w[1] } })

describe('T1161 kind totals (QRY-43)', () => {
  it('sums the priced kinds and keeps null when no kind carries USD', () => {
    expect(kindsTotal(kinds([100, 0.5], [10, 0.25], [1, 0.125]))).toBeCloseTo(0.875, 12)
    expect(kindsTotal(kinds([100, 0.5], [10, null], [1, 0.125]))).toBeCloseTo(0.625, 12)
    expect(kindsTotal(kinds())).toBeNull()
  })

  it('counts tokens only from the kinds that carry them', () => {
    expect(kindsTokTotal(kinds([100, 1], [10, null], [1, 2]))).toBe(111)
    expect(kindsTokTotal(kinds())).toBeNull()
  })

  it('says a bar exists only when a kind carries USD', () => {
    expect(hasKinds(kinds([1, null], [1, 0], [1, 0]))).toBe(true)
    expect(hasKinds(kinds([1, null], [1, null], [1, null]))).toBe(false)
  })
})

describe('T1161 bar scale (S-b)', () => {
  const TRACK = 104
  it('scales a row against the largest sibling and clamps at the track', () => {
    expect(costBarWidth(1, 4, TRACK)).toBe(TRACK / 4)
    expect(costBarWidth(4, 4, TRACK)).toBe(TRACK)
    expect(costBarWidth(8, 4, TRACK)).toBe(TRACK)
    expect(costBarWidth(0, 4, TRACK)).toBe(0)
    expect(costBarWidth(1, 0, TRACK)).toBe(0)
  })

  it('draws a non-zero bar at least 2 px wide (S-b), so a $0.09 row shows a mark beside a $33 row', () => {
    expect(costBarWidth(0.088141, 33.131335, TRACK)).toBe(MIN_BAR_PX)
    expect(costBarWidth(0.143839, 33.131335, TRACK)).toBe(MIN_BAR_PX)
    expect(costBarWidth(0.5, 33.131335, TRACK)).toBe(MIN_BAR_PX)
    // Above the floor the width still scales, and never leaves the track.
    expect(costBarWidth(8, 4, TRACK)).toBe(TRACK)
    expect(costBarWidth(1, 10_000, 1)).toBe(1)
  })

  it('lists the kinds in tooltip order with their theme colours', () => {
    expect(KINDS.map((k) => k.key)).toEqual(['reread', 'new', 'wrote'])
    expect(KINDS.map((k) => k.color)).toEqual(['var(--cost-part-cache-read)', 'var(--cost-part-cache-write)', 'var(--cost-part-out)'])
  })
})

describe('T1161 ≈ money rounding', () => {
  it('rounds under $0.01 to one significant digit, to $1 to two, then two decimals', () => {
    expect(approxMoney(0)).toBe('≈$0')
    expect(approxMoney(0.0042)).toBe('≈$0.004')
    expect(approxMoney(0.00086)).toBe('≈$0.0009')
    expect(approxMoney(0.084671)).toBe('≈$0.085')
    expect(approxMoney(0.119872)).toBe('≈$0.12')
    expect(approxMoney(2.09)).toBe('≈$2.09')
    expect(approxMoney(null)).toBe('—')
  })

  it('states a boundary value at the boundary it rounds to, never with the next digit\'s precision', () => {
    // Under $0.01: one significant digit; from $0.0095 that digit is $0.01.
    expect(approxMoney(0.0099)).toBe('≈$0.01')
    expect(approxMoney(0.0095)).toBe('≈$0.01')
    expect(approxMoney(0.00949)).toBe('≈$0.009')
    // $0.01 to $1: two significant digits.
    expect(approxMoney(0.01)).toBe('≈$0.010')
    expect(approxMoney(0.999)).toBe('≈$1.0')
    expect(approxMoney(1.0)).toBe('≈$1.00')
    // A value that rounds up into the $0.10 band prints that band's two decimals, not three.
    expect(approxMoney(0.0995)).toBe('≈$0.10')
    expect(approxMoney(0.0999)).toBe('≈$0.10')
    expect(approxMoney(0.0994)).toBe('≈$0.099')
  })

  it('prints tooltip money exact enough to add up: 6 decimals under $1', () => {
    expect(tipMoney(0.020582)).toBe('$0.020582')
    expect(tipMoney(33.13)).toBe('$33.13')
    expect(tipMoney(null)).toBe('—')
  })
})

describe('T1161 small tooltip formats', () => {
  it('prints shares and context sizes', () => {
    expect(pctText(0.0012)).toBe('0.12%')
    expect(pctText(0.499)).toBe('49.9%')
    expect(tokK(223953)).toBe('224k')
    expect(tokK(1994)).toBe('2k')
    expect(tokK(null)).toBe('—')
  })

  it('words the compaction way and title (C2)', () => {
    expect(compactionWay('note')).toBe('plugin reload, no model call')
    expect(compactionWay('summary')).toBe('model summary')
    expect(compactionTitle('manual')).toBe('Compaction (manual)')
    expect(compactionTitle('auto')).toBe('Compaction (auto)')
  })

  it('finds the asking call two before the first re-reading call (QRY-43a)', () => {
    expect(askedCallOf(6)).toBe(4)
    expect(askedCallOf(null)).toBeNull()
  })
})
