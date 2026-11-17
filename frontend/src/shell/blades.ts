import { openBlades, type BladeLevel, type UrlState } from '../state/url'

/** Agent blades repeat, so they need a key that includes their index (T1148). */
export type AgentBladeKey = `agent:${number}`
export type BladeKey = BladeLevel | AgentBladeKey

export function agentBladeKey(index: number): AgentBladeKey {
  return `agent:${index}`
}

const LEVELS: readonly BladeLevel[] = ['explorer', 'session', 'review', 'turn', 'agent', 'detail']

/** Split a blade key into its level and, for an agent, its index. */
export function parseBladeKey(key: string): { level: BladeLevel; index: number | null } {
  if (key.startsWith('agent:')) {
    const index = Number(key.slice('agent:'.length))
    if (!Number.isInteger(index) || index < 0) throw new Error(`invalid agent blade key: ${key}`)
    return { level: 'agent', index }
  }
  if (!(LEVELS as readonly string[]).includes(key)) throw new Error(`unknown blade key: ${key}`)
  return { level: key as BladeLevel, index: null }
}

/** The open blades, from the URL (F1a's `openBlades`): the explorer, the session, the turn, one key per `ag` entry, then the detail. */
export function bladeKeys(url: UrlState): BladeKey[] {
  let index = 0
  return openBlades(url).map((level): BladeKey => (level === 'agent' ? agentBladeKey(index++) : level))
}

/** SES-5: when the set of open blades changes (open or close), the newest takes focus. Otherwise focus stays. */
export function focusAfterChange(prev: readonly string[], keys: readonly string[], current: string): string {
  const same = prev.length === keys.length && prev.every((k, i) => k === keys[i])
  return same && keys.includes(current) ? current : keys[keys.length - 1]
}
