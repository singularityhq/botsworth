import { describe, expect, it } from 'vitest'
import { parseTurnTitle } from './turnTitle'

describe('T1161 turn titles (N1): the pattern table', () => {
  it('reads a grid notice as task, state and agent', () => {
    const t = parseTurnTitle('<grid-notice task="gt297" agent="t1144-d1" state="done" ran="3m"> Wrote /Users/ajeesh/projects/master-control/.mc/tasks/x.md')
    expect(t.chip).toBe('grid')
    expect(t.gist).toBe('gt297 done · t1144-d1')
  })

  it('reads a cross-session message from its from-name, even when the label clips before the body', () => {
    const withBody = parseTurnTitle('Another Claude session sent a message: <cross-session-message from="uds:/tmp/x.sock" from-name="mothership">MC: Ajeesh answered plan-v3. Next: build it.')
    expect(withBody.chip).toBe('message')
    expect(withBody.gist).toBe('mothership · MC: Ajeesh answered plan-v3.')
    const clipped = parseTurnTitle('Another Claude session sent a message: <cross-session-message from="uds:/tmp/cc-socks/82789.sock" from-name="mothership"')
    expect(clipped.chip).toBe('message')
    expect(clipped.gist).toBe('mothership')
  })

  it('reads a task notification as status and summary', () => {
    const t = parseTurnTitle('<task-notification><external-task-property name="name" value="Build"/></external-task-properties><status>completed</status>\n<summary>Agent \'Opus review\' finished</summary>')
    expect(t.chip).toBe('task')
    expect(t.gist).toBe('completed · Agent \'Opus review\' finished')
  })

  it('reads an mc-restart record as restart number and reason', () => {
    const t = parseTurnTitle('[mc-restart] task t1144 · restart 2 · reload (ctx) · reason: auto compaction\nContinue from the save point.')
    expect(t.chip).toBe('restart')
    expect(t.gist).toBe('restart 2 · auto compaction')
  })

  it('reads a plugin message from its [mc-…] tag, with or without the envelope the adapter strips (DM-21)', () => {
    const stripped = parseTurnTitle('[mc-resume] Continue from the restart message: do the next step in state/INTENT.md.')
    expect(stripped.chip).toBe('plugin')
    expect(stripped.gist).toBe('[mc-resume] Continue from the restart message: do the…')
    const enveloped = parseTurnTitle('The mc-worker plugin sent a message: [mc-save] This is a save point: nothing is restarted now.')
    expect(enveloped.chip).toBe('plugin')
    expect(enveloped.gist).toBe('[mc-save] This is a save point: nothing is…')
  })

  it('does not call an unrelated bracketed label a plugin', () => {
    const t = parseTurnTitle('[draft] notes on the plan')
    expect(t.chip).toBe('you')
    expect(t.gist).toBe('[draft] notes on the plan')
  })
})

describe('T1161 turn titles (N1): no match keeps the raw text', () => {
  it('keeps the first sentence of a typed ask with the you chip', () => {
    expect(parseTurnTitle('viel passowrd')).toEqual({ chip: 'you', gist: 'viel passowrd' })
    expect(parseTurnTitle('the app is open, but locked - I need to check the state. Then continue.')).toEqual({
      chip: 'you',
      gist: 'the app is open, but locked - I need to check the state.',
    })
  })

  it('clips a long raw text at a word boundary', () => {
    const t = parseTurnTitle(`${'word '.repeat(40)}.`)
    expect(t.gist.length).toBeLessThanOrEqual(111)
    expect(t.gist.endsWith('…')).toBe(true)
  })

  it('keeps an empty label empty', () => {
    expect(parseTurnTitle('')).toEqual({ chip: 'you', gist: '' })
  })
})
