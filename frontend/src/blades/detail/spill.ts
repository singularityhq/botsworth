/**
 * CONTRACT — T1158 parsing of Claude's spilled-output shapes and its page locator.
 * GUARANTEES: `parseSpill` recognises both the `<persisted-output>` wrapper and a structured tool-result object with
 *   `persistedOutputPath`/`persistedOutputSize`, returning a size label, a preview and the preview's byte length when known;
 *   `parseLocator` returns the offset and the real consumed byte length of a `B<offset>+<len>` locator.
 * EXPECTS: the text of an `output` source, and the locator of a `spill` source response.
 * FAILURE BEHAVIOR: text in neither shape returns null; a malformed locator throws.
 * DOES NOT: read spill files, fetch, or hold any text beyond the preview.
 */

import { countLines, fmtBytes, utf8Bytes } from './detail.logic'
import { displayItems, outputRows } from './outputRows'

/** T1158: the size and line count the Output header prints; `size` null keeps the stored size. */
export interface OutputMeta {
  size: string | null
  lines: number
}

/**
 * T1158: the Output header's count and size for a source before any spill is loaded — the same rule the well
 * draws (a decoded key/value view counts its items, a spill preview counts its own lines). Null when the well has
 * no line count of its own (a tailed output: the header keeps the stored size alone).
 */
export function outputMetaOf(text: string, tail: string | null): OutputMeta | null {
  if (tail !== null) return null
  const spill = parseSpill(text)
  if (spill !== null) return { size: fmtBytes(utf8Bytes(spill.preview)), lines: countLines(spill.preview) }
  const rows = outputRows(text)
  return { size: null, lines: rows === null ? countLines(text) : displayItems(rows).length }
}

export interface SpillPreview {
  sizeLabel: string
  preview: string
  /** UTF-8 bytes of the preview for a structured result; null for the wrapper's fixed 2 KB cut. */
  previewBytes: number | null
  /** The size Claude recorded for the spill file, in bytes; null when only the wrapper's text label is known. */
  recordedBytes: number | null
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
  if (text.startsWith(OPEN)) return parseWrapper(text)
  return parseStructured(text)
}

function parseWrapper(text: string): SpillPreview | null {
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
  return { sizeLabel, preview, previewBytes: null, recordedBytes: null }
}

function parseStructured(text: string): SpillPreview | null {
  let root: unknown
  try {
    root = JSON.parse(text)
  } catch {
    return null // FALLBACK-OK: T1158 (output that is not JSON keeps the raw and key/value views)
  }
  if (root === null || typeof root !== 'object' || Array.isArray(root)) return null
  const object = root as Record<string, unknown>
  if (typeof object.persistedOutputPath !== 'string') return null
  const size = object.persistedOutputSize
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
  const stdout = object.stdout
  const stderr = object.stderr
  const preview = typeof stdout === 'string'
    ? typeof stderr === 'string' && stderr !== '' ? `${stdout}\n\n${stderr}` : stdout
    : JSON.stringify(root, null, 2)
  return { sizeLabel: fmtBytes(size), preview, previewBytes: utf8Bytes(preview), recordedBytes: size }
}

export function parseLocator(locator: string): SpillLocator {
  const parts = LOCATOR.exec(locator)
  if (parts === null) throw new Error(`invalid spill locator: ${locator}`)
  return { offset: Number(parts[1]), length: Number(parts[2]) }
}
