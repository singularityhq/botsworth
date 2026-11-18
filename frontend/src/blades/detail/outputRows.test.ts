import { describe, expect, it } from 'vitest'
import { windowItems } from './detail.logic'
import { displayItems, outputRows, OUTPUT_ROW_DEPTH } from './outputRows'

describe('JSON output rows (T1158)', () => {
  it('flattens nested objects and arrays into dotted/indexed keys', () => {
    expect(outputRows('{"result":{"items":[{"name":"alpha","n":1}]},"ok":true}')).toEqual([
      { kind: 'kv', key: 'result.items[0].name', value: 'alpha' },
      { kind: 'kv', key: 'result.items[0].n', value: '1' },
      { kind: 'kv', key: 'ok', value: 'true' },
    ])
  })

  it('keys a top-level array by index', () => {
    expect(outputRows('[{"x":1},[2,null]]')).toEqual([
      { kind: 'kv', key: '[0].x', value: '1' },
      { kind: 'kv', key: '[1][0]', value: '2' },
      { kind: 'kv', key: '[1][1]', value: 'null' },
    ])
  })

  it('flattens a JSON object held in a string', () => {
    expect(outputRows(JSON.stringify({ payload: JSON.stringify({ nested: { ok: true } }) }))).toEqual([
      { kind: 'kv', key: 'payload.nested.ok', value: 'true' },
    ])
  })

  it('decodes a multi-line string leaf into a key line and one line per value line', () => {
    const rows = outputRows(JSON.stringify({ log: 'first\nsecond "quoted"' }))!
    expect(rows).toEqual([{ kind: 'kv', key: 'log', value: 'first\nsecond "quoted"' }])
    expect(rows[0].value).not.toContain('\\n')
    expect(displayItems(rows)).toEqual([
      { kind: 'key', key: 'log' },
      { kind: 'text', text: 'first' },
      { kind: 'text', text: 'second "quoted"' },
    ])
  })

  it('keeps empty containers as values', () => {
    expect(outputRows('{"a":{},"b":[]}')).toEqual([
      { kind: 'kv', key: 'a', value: '{}' },
      { kind: 'kv', key: 'b', value: '[]' },
    ])
    expect(outputRows('{}')).toEqual([{ kind: 'kv', key: '', value: '{}' }])
    expect(outputRows('[]')).toEqual([{ kind: 'kv', key: '', value: '[]' }])
  })

  it('flattens under the depth cap and keeps deeper JSON strings as text', () => {
    // The root object is level 0 and its string field is level 1.
    let within: unknown = { leaf: 'done' }
    for (let i = 0; i < OUTPUT_ROW_DEPTH - 2; i++) within = JSON.stringify(within)
    expect(outputRows(JSON.stringify({ deep: within }))).toEqual([{ kind: 'kv', key: 'deep.leaf', value: 'done' }])

    let past: unknown = { leaf: 'done' }
    for (let i = 0; i < OUTPUT_ROW_DEPTH - 1; i++) past = JSON.stringify(past)
    expect(outputRows(JSON.stringify({ deep: past }))).toEqual([{ kind: 'kv', key: 'deep', value: '{"leaf":"done"}' }])
  })

  it('returns null for empty, invalid and scalar-root JSON so the raw view stays', () => {
    for (const text of ['', '   ', 'not json', '{', '42', '"x"', 'true', 'null']) {
      expect(outputRows(text)).toBeNull()
    }
  })

  it('counts the key line and each value line in the head/tail window', () => {
    const log = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n')
    const items = displayItems(outputRows(JSON.stringify({ log }))!)
    expect(items[0]).toEqual({ kind: 'key', key: 'log' })
    expect(items).toHaveLength(101)
    const view = windowItems(items)
    expect(view.head).toHaveLength(20)
    expect(view.hidden).toBe(76)
    expect(view.middle).toHaveLength(76)
    expect(view.tail).toEqual(items.slice(-5))
  })
})
