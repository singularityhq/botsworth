// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Money } from './figures'

afterEach(cleanup)

describe('Money (SYS-29)', () => {
  it('renders a sub-cent cost as <$0.01, and an exact 0 as $0.00', () => {
    render(<><Money value={0.003} /><Money value={0} /></>)
    expect(screen.getByText('<$0.01')).toBeTruthy()
    expect(screen.getByText('$0.00')).toBeTruthy()
  })
})
