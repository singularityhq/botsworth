/**
 * T1161 (N1): readable turn titles. A small pattern table turns a turn's raw label into a source chip (grid,
 * message, task, restart, plugin, you) and a short gist; no match keeps the raw text with the `you` chip. Port of
 * the prototype's `parse_title` (`T/v4/proto/data.py`), adapted to the stored label: the adapter already strips the
 * "The mc plugin sent a message:" envelope (DM-21) and clips at 120 chars, so the patterns tolerate a body that
 * never arrives. Pure: label in, chip and gist out.
 */

/** `s1` and `w` of a body, as the prototype computes them (`data.py` `first_sentence` / `first_words`). */
const SENT = /(?<=[.!?])\s|\n/

function stripMarkup(s: string): string {
  return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function firstSentence(s: string, max = 110): string {
  const t = stripMarkup(s)
  const cut = SENT.exec(t)
  const one = cut === null ? t : t.slice(0, cut.index) // FALLBACK-OK: N1 (a text with no sentence end is its own first sentence)
  if (one.length <= max) return one
  const words = one.slice(0, max)
  const sp = words.lastIndexOf(' ')
  return `${sp === -1 ? words : words.slice(0, sp)}…`
}

function firstWords(s: string, k = 7): string {
  const w = stripMarkup(s).split(' ').filter((x) => x !== '')
  return `${w.slice(0, k).join(' ')}${w.length > k ? '…' : ''}`
}

const gistOf = (tpl: (g: Record<string, string>) => string) => (m: RegExpMatchArray): string => {
  // Every pattern in the table declares its named groups, `body` included; a match without them is a broken pattern, not a state to fall back on.
  if (m.groups === undefined) throw new Error(`turnTitle pattern matched with no groups: ${m[0]}`)
  const g = m.groups
  const body = g.body
  return tpl({ ...g, s1: firstSentence(body), w: firstWords(body) }).replace(/\s+/g, ' ').trim()
}

/**
 * The pattern table, first match wins. Each `gist` mirrors the prototype's N1 template for that source.
 * `cross-session` and `grid-notice` end with `[^>]*>?` because the stored label may clip before the envelope closes.
 */
const PATTERNS: readonly { chip: 'grid' | 'message' | 'task' | 'restart' | 'plugin'; regex: RegExp; of: (m: RegExpMatchArray) => string }[] = [
  {
    chip: 'grid',
    regex: /^<grid-notice task="(?<task>[^"]*)" agent="(?<agent>[^"]*)" state="(?<state>[^"]*)"[^>]*>?\s*(?<body>.*)$/,
    of: gistOf((g) => `${g.task} ${g.state} · ${g.agent}`),
  },
  {
    chip: 'message',
    regex: /^Another Claude session sent a message:\s*<cross-session-message[^>]*from-name="(?<name>[^"]*)"[^>]*>?\s*(?<body>.*)$/,
    of: gistOf((g) => (g.s1 === '' ? g.name : `${g.name} · ${g.s1}`)),
  },
  {
    chip: 'task',
    regex: /^<task-notification>.*?<status>(?<status>[^<]*)<\/status>\s*<summary>(?<body>.*?)<\/summary>/s,
    of: gistOf((g) => `${g.status} · ${firstSentence(g.body)}`),
  },
  {
    chip: 'restart',
    regex: /^\[mc-restart\] task \S+ · restart (?<n>\d+) · [^·]+ · reason: (?<reason>[^\n]*)\n?(?<body>.*)$/,
    of: gistOf((g) => `restart ${g.n} · ${g.reason}`),
  },
  {
    // DM-21 already stripped the "The mc-… plugin sent a message:" envelope from the stored label.
    chip: 'plugin',
    regex: /^(?:The mc-[a-z]+ plugin sent a message:\s*)?\[(?<tag>[^\]]+)\]\s*(?<body>.*)$/,
    of: gistOf((g) => `[${g.tag}] ${g.w}`),
  },
  {
    chip: 'message',
    regex: /^<mc-message from="(?<from>[^"]*)" kind="(?<kind>[^"]*)">?\s*(?<body>.*)$/,
    of: gistOf((g) => (g.s1 === '' ? g.kind : `${g.kind} · ${g.s1}`)),
  },
]

export interface TurnTitle {
  /** The muted source chip: who or what started the turn. */
  chip: string
  /** The gist; the raw text when no pattern matched. */
  gist: string
}

/** No match keeps the raw text, clipped at a word boundary when the label is long. */
function clipRaw(s: string, max = 110): string {
  if (s.length <= max) return s
  const words = s.slice(0, max)
  const sp = words.lastIndexOf(' ')
  return `${sp === -1 ? words : words.slice(0, sp)}…`
}

/** N1: a turn's title from its label. No match keeps the raw text with the `you` chip. */
export function parseTurnTitle(label: string): TurnTitle {
  for (const p of PATTERNS) {
    const m = p.regex.exec(label)
    if (m === null) continue
    // The plugin pattern is the one broad enough to catch text it should not: only a leading `[mc-…]` tag is a plugin.
    if (p.chip === 'plugin' && !/^(?:The mc-[a-z]+ plugin sent a message:\s*)?\[mc-[a-z-]+\]/.test(label)) continue
    return { chip: p.chip, gist: p.of(m) }
  }
  return { chip: 'you', gist: clipRaw(label) }
}
