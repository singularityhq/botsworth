import { describe, expect, it } from 'vitest'
import { parseLocator, parseSpill } from './spill'

const wrapper = (preview: string, closing = true) =>
  [
    '<persisted-output>',
    'Output too large (89.4KB). Full output saved to: /tmp/claude/-project/1234/abc.txt',
    '',
    'Preview (first 2KB):',
    preview,
    ...(closing ? ['</persisted-output>'] : []),
  ].join('\n')

describe('parseSpill', () => {
  it('reads the size label and the preview between the marker and the closing tag', () => {
    expect(parseSpill(wrapper('first line\nsecond line'))).toEqual({ sizeLabel: '89.4KB', preview: 'first line\nsecond line' })
  })

  it('works when the closing tag is absent', () => {
    expect(parseSpill(wrapper('cut text', false))).toEqual({ sizeLabel: '89.4KB', preview: 'cut text' })
  })

  it('falls back to the blank line when there is no preview marker', () => {
    const text = '<persisted-output>\nOutput too large (38KB). Full output saved to: /tmp/x/abc.txt\n\nraw preview\n</persisted-output>'
    expect(parseSpill(text)).toEqual({ sizeLabel: '38KB', preview: 'raw preview' })
  })

  it('returns null for ordinary output and for text without the size line', () => {
    expect(parseSpill('plain output\nsecond line')).toBeNull()
    expect(parseSpill('<persisted-output>\nno size here')).toBeNull()
  })
})

describe('parseLocator', () => {
  it('splits the byte offset and the real consumed length', () => {
    expect(parseLocator('B1048576+1048579')).toEqual({ offset: 1048576, length: 1048579 })
  })

  it('rejects a malformed locator', () => {
    expect(() => parseLocator('l')).toThrow('invalid spill locator')
  })
})
