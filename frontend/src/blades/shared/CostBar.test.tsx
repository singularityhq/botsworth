// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Kinds } from '../../api/types'
import { CostBar, GhostBar } from './CostBar'

afterEach(cleanup)

const kinds = (r: number, n: number, w: number): Kinds => ({ reread: { tok: 1, usd: r }, new: { tok: 1, usd: n }, wrote: { tok: 1, usd: w } })
const tip = () => <span>tip</span>

describe('T1161 CostBar (S-b, QRY-43)', () => {
  it('draws one segment per priced kind, in the three kind colours', () => {
    const { container } = render(<CostBar kinds={kinds(1, 0, 2)} scale={4} tip={tip} />)
    const segs = container.querySelectorAll('i[style*="--cost-part"]')
    expect(segs).toHaveLength(2)
    expect(segs[0].getAttribute('style')).toContain('var(--cost-part-cache-read)')
    expect(segs[1].getAttribute('style')).toContain('var(--cost-part-out)')
  })

  it('draws no bar at all when every kind USD is null (a reported-total-only row)', () => {
    const { container } = render(
      <CostBar kinds={{ reread: { tok: 1, usd: null }, new: { tok: 1, usd: null }, wrote: { tok: 1, usd: null } }} scale={4} tip={tip} />,
    )
    expect(container.querySelectorAll('i')).toHaveLength(0)
  })

  it('scales its width to the largest sibling and clamps there', () => {
    const { container } = render(<CostBar kinds={kinds(1, 0, 0)} scale={4} tip={tip} />)
    const bar = container.querySelector('i[style*="--cost-part"]')!.parentElement!
    expect(bar.getAttribute('style')).toContain('width: 26px') // 1 of 4 on the 104 px track
    const { container: big } = render(<CostBar kinds={kinds(8, 0, 0)} scale={4} tip={tip} />)
    const barBig = big.querySelector('i[style*="--cost-part"]')!.parentElement!
    expect(barBig.getAttribute('style')).toContain('width: 104px') // clamped: never wider than the track
  })
})

describe('T1161 GhostBar (A5, QRY-43a)', () => {
  it('draws a dashed outline with no fill, on the same scale, with a › when it exceeds it', () => {
    const { container } = render(<GhostBar usd={0.5} scale={2} tip={<span>tip</span>} />)
    const ghost = container.querySelector('.border-dashed')!
    expect(ghost).toBeTruthy()
    expect(ghost.getAttribute('style')).toContain('width: 26px')
    expect(ghost.textContent).not.toContain('›')
    const { container: clip } = render(<GhostBar usd={3} scale={2} tip={<span>tip</span>} />)
    const clipped = clip.querySelector('.border-dashed')!
    expect(clipped.getAttribute('style')).toContain('width: 104px')
    expect(clipped.textContent).toContain('›')
  })

  it('draws nothing when there is no estimate', () => {
    const { container } = render(<GhostBar usd={null} scale={2} tip={<span>tip</span>} />)
    expect(container.querySelectorAll('.border-dashed')).toHaveLength(0)
  })
})
