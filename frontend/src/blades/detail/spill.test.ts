import { describe, expect, it } from 'vitest'
import { utf8Bytes } from './detail.logic'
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

const structured = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    stdout: 'first line\nsecond line',
    stderr: '',
    interrupted: false,
    isImage: false,
    noOutputExpected: false,
    persistedOutputPath: '/tmp/claude/x/tool-results/abc.txt',
    persistedOutputSize: 38874,
    ...overrides,
  })

describe('parseSpill', () => {
  it('reads the size label and the preview between the marker and the closing tag', () => {
    expect(parseSpill(wrapper('first line\nsecond line'))).toEqual({ sizeLabel: '89.4KB', preview: 'first line\nsecond line', previewBytes: null, recordedBytes: null })
  })

  it('works when the closing tag is absent', () => {
    expect(parseSpill(wrapper('cut text', false))).toEqual({ sizeLabel: '89.4KB', preview: 'cut text', previewBytes: null, recordedBytes: null })
  })

  it('falls back to the blank line when there is no preview marker', () => {
    const text = '<persisted-output>\nOutput too large (38KB). Full output saved to: /tmp/x/abc.txt\n\nraw preview\n</persisted-output>'
    expect(parseSpill(text)).toEqual({ sizeLabel: '38KB', preview: 'raw preview', previewBytes: null, recordedBytes: null })
  })

  it('returns null for ordinary output and for text without the size line', () => {
    expect(parseSpill('plain output\nsecond line')).toBeNull()
    expect(parseSpill('<persisted-output>\nno size here')).toBeNull()
  })

  it('reads a structured tool result with a byte-length preview', () => {
    expect(parseSpill(structured({ stdout: 'héllo' }))).toEqual({ sizeLabel: '38 KB', preview: 'héllo', previewBytes: utf8Bytes('héllo'), recordedBytes: 38874 })
  })

  it('appends non-empty stderr after a blank line', () => {
    expect(parseSpill(structured({ stdout: 'out', stderr: 'err' }))).toEqual({ sizeLabel: '38 KB', preview: 'out\n\nerr', previewBytes: utf8Bytes('out\n\nerr'), recordedBytes: 38874 })
  })

  it('uses pretty JSON when stdout is not a string', () => {
    const text = structured({ stdout: 42 })
    const pretty = JSON.stringify(JSON.parse(text), null, 2)
    expect(parseSpill(text)).toEqual({ sizeLabel: '38 KB', preview: pretty, previewBytes: utf8Bytes(pretty), recordedBytes: 38874 })
  })

  it('returns null when the size is missing or is not a number', () => {
    expect(parseSpill(JSON.stringify({ persistedOutputPath: '/x' }))).toBeNull()
    expect(parseSpill(structured({ persistedOutputSize: '38874' }))).toBeNull()
  })

  it('returns null for JSON that is not an object or has no saved-output path', () => {
    expect(parseSpill('[]')).toBeNull()
    expect(parseSpill('42')).toBeNull()
    expect(parseSpill(JSON.stringify({ stdout: 'hello' }))).toBeNull()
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
