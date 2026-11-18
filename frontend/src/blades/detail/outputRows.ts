/**
 * CONTRACT — T1158 key/value view of JSON tool output.
 * GUARANTEES: `outputRows` returns one row per leaf when the text is a JSON object or array. Nested containers become dotted/indexed
 *   keys; empty containers read `{}` / `[]`; object/array strings are parsed and flattened under their key. `displayItems` gives a short
 *   row one line and a long row a key line plus one line per value line.
 * EXPECTS: the complete output text; at most five nested string-decoded or container levels are flattened.
 * FAILURE BEHAVIOR: invalid, empty and scalar-root JSON returns null; a string leaf that is not JSON stays decoded text; a value past the
 *   depth cap stays as its JSON text.
 * DOES NOT: change the output text, drop keys, or interpret non-JSON output.
 */

export type OutputRow = { kind: 'kv'; key: string; value: string }

export type DisplayItem =
  | { kind: 'kv'; key: string; value: string }
  | { kind: 'key'; key: string }
  | { kind: 'text'; text: string }

export const OUTPUT_ROW_DEPTH = 5

const LONG_VALUE = 80
const PARSE_FAILED = Symbol('parse-failed')

export function outputRows(text: string): OutputRow[] | null {
  if (text.trim() === '') return null
  const root = parseJson(text)
  if (root === PARSE_FAILED || !isContainer(root)) return null
  const rows: OutputRow[] = []
  flatten(root, '', 0, rows)
  return rows
}

export function displayItems(rows: readonly OutputRow[]): DisplayItem[] {
  const items: DisplayItem[] = []
  for (const row of rows) {
    if (row.value.includes('\n') || row.value.length > LONG_VALUE) {
      items.push({ kind: 'key', key: row.key })
      for (const line of valueLines(row.value)) items.push({ kind: 'text', text: line })
    } else {
      items.push(row)
    }
  }
  return items
}

function flatten(value: unknown, key: string, depth: number, rows: OutputRow[]): void {
  if (typeof value === 'string') {
    flattenString(value, key, depth, rows)
    return
  }
  if (!isContainer(value) || depth >= OUTPUT_ROW_DEPTH) {
    const text = JSON.stringify(value)
    if (text === undefined) throw new Error('A JSON value has no text form')
    rows.push({ kind: 'kv', key, value: text })
    return
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      rows.push({ kind: 'kv', key, value: '[]' })
      return
    }
    value.forEach((item, i) => flatten(item, `${key}[${i}]`, depth + 1, rows))
    return
  }
  const entries = Object.entries(value)
  if (entries.length === 0) {
    rows.push({ kind: 'kv', key, value: '{}' })
    return
  }
  for (const [name, item] of entries) flatten(item, key === '' ? name : `${key}.${name}`, depth + 1, rows)
}

function flattenString(text: string, key: string, depth: number, rows: OutputRow[]): void {
  let current = text
  let nextDepth = depth
  while (nextDepth < OUTPUT_ROW_DEPTH) {
    const parsed = parseJson(current)
    if (parsed === PARSE_FAILED) break
    if (isContainer(parsed)) {
      flatten(parsed, key, nextDepth + 1, rows)
      return
    }
    if (typeof parsed !== 'string') break
    current = parsed
    nextDepth += 1
  }
  rows.push({ kind: 'kv', key, value: current })
}

function parseJson(text: string): unknown | typeof PARSE_FAILED {
  if (text.trim() === '') return PARSE_FAILED
  try {
    return JSON.parse(text)
  } catch {
    return PARSE_FAILED // FALLBACK-OK: DET-24 (text that is not JSON keeps the raw output view; a string leaf keeps its decoded text)
  }
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === 'object'
}

function valueLines(value: string): string[] {
  const lines = value.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}
