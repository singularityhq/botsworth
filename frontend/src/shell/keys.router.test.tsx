// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useBladeKeys, useGlobalKeys } from './keys'

afterEach(cleanup)

function Harness({ handler }: { handler: (e: KeyboardEvent) => boolean | void }) {
  useBladeKeys('turn', handler)
  useGlobalKeys({
    bladeKeys: ['turn'],
    focusKey: 'turn',
    setFocusIndex: () => {},
    closeRightmost: () => {},
    togglePalette: () => {},
  })
  return <button type="button">Activate</button>
}

function key(target: EventTarget, value: string): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })
  target.dispatchEvent(e)
  return e
}

describe('useGlobalKeys (SYS-50)', () => {
  it.each(['Enter', ' '])('leaves %s on a focused button to the browser, even when the blade would consume it', (value) => {
    const handler = vi.fn(() => true)
    render(<Harness handler={handler} />)

    const e = key(screen.getByRole('button', { name: 'Activate' }), value)

    expect(e.defaultPrevented).toBe(false)
    expect(handler).not.toHaveBeenCalled()
  })

  it('still sends Enter from a non-interactive target to the focused blade', () => {
    const handler = vi.fn(() => true)
    render(<Harness handler={handler} />)

    const e = key(document.body, 'Enter')

    expect(e.defaultPrevented).toBe(true)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('still sends a key dispatched on window to the focused blade', () => {
    const handler = vi.fn(() => true)
    render(<Harness handler={handler} />)

    const e = key(window, 'j')

    expect(e.defaultPrevented).toBe(true)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})
