// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Kinds } from '../../api/types'
import { CostTip } from './CostTip'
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

describe('T1161 hover highlight (A2)', () => {
  const kinds = { reread: { tok: 1, usd: 0.2 }, new: { tok: 1, usd: 0.5 }, wrote: { tok: 1, usd: 0.3 } }
  const tip = (hover: 'reread' | 'new' | 'wrote' | null) => (
    <CostTip kind="kinds" label="Turn 1" kinds={kinds} hover={hover} parentName="the session" parentCost={2} />
  )

  it('marks the hovered kind\'s row in the tooltip and dims the others', () => {
    render(<CostTip kind="kinds" label="Turn 1" kinds={kinds} hover="new" parentName="the session" parentCost={2} />)
    const rowOf = (label: string) => screen.getByText(label).className
    expect(rowOf('new')).toContain('text-ink1')
    expect(rowOf('new')).toContain('font-medium')
    expect(rowOf('re-read')).toContain('opacity-40')
    expect(rowOf('wrote')).toContain('opacity-40')
  })

  it('highlights the row of the segment the pointer rests on, through the bar', async () => {
    vi.useFakeTimers()
    const { container } = render(<CostBar kinds={kinds} scale={1} tip={tip} />)
    fireEvent.pointerEnter(container.querySelector('i[style*="--cost-part-cache-write"]')!)
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    const box = document.querySelector('[role="tooltip"]')
    expect(box).toBeTruthy()
    expect(box!.querySelector('[style*="--cost-part-cache-write"]')).toBeTruthy()
    expect(box!.textContent).toContain('Turn 1')
    const label = [...box!.querySelectorAll('span')].find((s) => s.textContent === 'new')
    expect(label!.className).toContain('font-medium')
    const dimmed = [...box!.querySelectorAll('span')].find((s) => s.textContent === 're-read')
    expect(dimmed!.className).toContain('opacity-40')
    vi.useRealTimers()
  })
})
