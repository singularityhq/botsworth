import { useMemo } from 'react'
import { browserUrl, DEFAULT_URL_STATE, LEVEL_PARAMS, normalizeUrlState, parseUrl, serializeUrl } from './url'
import type { BladeLevel, UrlEnv, UrlState } from './url'
import { bladeKeys, parseBladeKey, type BladeKey } from '../shell/blades'

/**
 * URL writes. Opening a blade adds a history entry; every other change
 * rewrites the current one (EXP-76, SES-10), so Back closes the rightmost
 * blade. Closing a blade undoes the push that opened it (history.back())
 * when this tab made that push, and rewrites the entry otherwise (deep link,
 * reload), so one visible change is one history step.
 */

/** Identifies this page load; entries pushed by an earlier load or tab do not carry it. */
const TAB = Math.random().toString(36).slice(2)
interface OpenedTag {
  /** Which agent blade was pushed when `opened` is `agent` (T1148). */
  openedIndex?: number | null
  opened: BladeLevel
  tab: string
  /** Opened over a Review (the scope review, or the session Review's evidence link): closing rewrites the URL instead of going back, so Esc and the "Sessions" crumb do not return to the Review (EXP-9, REV-6, REV-21). Browser Back still does. */
  fromReview?: boolean
}
function isOpenedTag(v: unknown): v is OpenedTag {
  return typeof v === 'object' && v !== null && (v as OpenedTag).tab === TAB && typeof (v as OpenedTag).opened === 'string'
}

export type Patch = Partial<UrlState>
type BladeParam = Exclude<BladeLevel, 'explorer' | 'agent'>

export interface Nav {
  /** Change state in place: scope, cursor, measure, view, search, range, zoom. */
  replace(patch: Patch): void
  /** Add a history entry with the patch applied. */
  push(patch: Patch): void
  /**
   * Open the blade at `level` with `patch`. The blade's own parameters and
   * those of every deeper blade return to their defaults first.
   */
  openBlade(level: BladeParam, patch: Patch): void
  /**
   * Open an agent blade. `from` null opens it from the turn; an index opens a nested agent from that blade and
   * drops the agents to its right. The detail blade closes (T1148).
   */
  openAgent(from: number | null, engagement: string, patch?: Patch): void
  /** Open a row inside agent blade `i`: drop the agents to its right, then apply the patch (T1148). */
  openFromAgent(i: number, patch: Patch): void
  /** Close every blade deeper than `key`; an agent key keeps that agent and drops the ones to its right. */
  closeTo(key: BladeKey): void
}

const ORDER: readonly BladeParam[] = ['session', 'turn', 'detail']

function reset(state: UrlState, levels: readonly BladeParam[]): UrlState {
  const next: Record<string, unknown> = { ...state }
  for (const level of levels) for (const key of LEVEL_PARAMS[level]) next[key] = DEFAULT_URL_STATE[key]
  return next as unknown as UrlState
}

export function createNav(env: UrlEnv): Nav {
  const current = () => parseUrl(env.getSearch())
  const write = (state: UrlState, how: 'push' | 'replace', tag?: OpenedTag) => {
    const query = serializeUrl(normalizeUrlState(state))
    if (query === env.getSearch().replace(/^\?/, '')) return // same URL: no new entry
    if (how === 'push') env.push(query, tag)
    else env.replace(query)
  }
  return {
    replace: (patch) => write({ ...current(), ...patch }, 'replace'),
    push: (patch) => write({ ...current(), ...patch }, 'push'),
    // The scope review (REV-21) takes blade 1: every session-level blade closes and `review` is set.
    openBlade: (level, patch) =>
      write(
        level === 'review'
          ? { ...reset(current(), ORDER), ...patch, review: true }
          : { ...reset(current(), ORDER.slice(ORDER.indexOf(level))), ...patch },
        'push',
        { opened: level, tab: TAB, fromReview: level !== 'review' && (current().review || current().sview === 'review') },
      ),
    openAgent: (from, engagement, patch = {}) => {
      const cur = current()
      const ag = from === null ? [engagement] : cur.ag.slice(0, from + 1).concat(engagement)
      write(
        { ...cur, ...patch, ag, detail: false },
        'push',
        { opened: 'agent', openedIndex: ag.length - 1, tab: TAB, fromReview: cur.review || cur.sview === 'review' },
      )
    },
    openFromAgent: (i, patch) => {
      const cur = current()
      write(
        { ...cur, ag: cur.ag.slice(0, i + 1), ...patch },
        'push',
        { opened: 'detail', tab: TAB, fromReview: cur.review || cur.sview === 'review' },
      )
    },
    closeTo: (key) => {
      const cur = current()
      const keys = bladeKeys(cur)
      const topIx = keys.length - 1
      const targetIx = keys.indexOf(key)
      if (targetIx < 0 || targetIx >= topIx) return
      const top = parseBladeKey(keys[topIx])
      const tag = env.getState()
      const ownPush =
        isOpenedTag(tag) &&
        tag.opened === top.level &&
        (top.level !== 'agent' || tag.openedIndex === top.index) &&
        !tag.fromReview
      if (topIx - targetIx === 1 && ownPush) {
        env.back()
        return
      }
      const { level: targetLevel, index: targetIndex } = parseBladeKey(key)
      const next =
        targetLevel === 'agent'
          ? { ...cur, ag: cur.ag.slice(0, (targetIndex ?? 0) + 1), detail: false }
          : targetLevel === 'turn'
            ? { ...reset(cur, ORDER.slice(ORDER.indexOf('turn') + 1)), ag: [] }
            : reset(cur, targetLevel === 'explorer' ? ORDER : targetLevel === 'review' ? ORDER.slice(1) : ORDER.slice(ORDER.indexOf(targetLevel) + 1))
      write(next, 'replace')
    },
  }
}

export function useNav(): Nav {
  return useMemo(() => createNav(browserUrl), [])
}
