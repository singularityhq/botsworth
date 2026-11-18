/**
 * CONTRACT — T1158 parsing of Claude's `persisted-output` wrapper and its spill-page locator.
 * GUARANTEES: `parseSpill` returns the size label exactly as written and the preview text after the preview marker (or the blank line),
 *   without the closing tag; `parseLocator` returns the offset and the real consumed byte length of a `B<offset>+<len>` locator.
 * EXPECTS: the text of an `output` source, and the locator of a `spill` source response.
 * FAILURE BEHAVIOR: text that is not a wrapper returns null; a malformed locator throws.
 * DOES NOT: read spill files, fetch, or hold any text beyond the preview.
 */

export interface SpillPreview {
  sizeLabel: string
  preview: string
}

export interface SpillLocator {
  offset: number
  length: number
}

const OPEN = '<persisted-output>'
const CLOSE = '</persisted-output>'
const PREVIEW_MARKER = 'Preview (first 2KB):'
const SIZE_LINE = /^Output too large \(([^)]*)\)/
const LOCATOR = /^B(\d+)\+(\d+)$/

export function parseSpill(text: string): SpillPreview | null {
  if (!text.startsWith(OPEN)) return null
  const lines = text.split('\n')
  const sizeIndex = lines.findIndex((line, i) => i > 0 && SIZE_LINE.test(line))
  if (sizeIndex < 0) return null
  const sizeLabel = SIZE_LINE.exec(lines[sizeIndex])![1]
  const markerIndex = lines.findIndex((line, i) => i > sizeIndex && line.trim() === PREVIEW_MARKER)
  const blankIndex = lines.findIndex((line, i) => i > sizeIndex && line === '')
  const start = markerIndex >= 0 ? markerIndex + 1 : blankIndex >= 0 ? blankIndex + 1 : lines.length
  let preview = lines.slice(start).join('\n')
  const close = preview.indexOf(CLOSE)
  if (close >= 0) preview = preview.slice(0, close)
  if (preview.endsWith('\n')) preview = preview.slice(0, -1)
  return { sizeLabel, preview }
}

export function parseLocator(locator: string): SpillLocator {
  const parts = LOCATOR.exec(locator)
  if (parts === null) throw new Error(`invalid spill locator: ${locator}`)
  return { offset: Number(parts[1]), length: Number(parts[2]) }
}
