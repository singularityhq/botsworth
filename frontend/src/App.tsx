import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PaletteHost } from './blades/explorer/palette'
import { AgentBlade } from './blades/agent'
import { DetailBlade } from './blades/detail'
import { ExplorerBlade } from './blades/explorer'
import { ScopeReviewBlade } from './blades/review'
import { SessionBlade } from './blades/session'
import { TurnBlade } from './blades/turn'
import { useNav } from './state/nav'
import { useUrlState, type BladeLevel } from './state/url'
import { BladeStrip, type BladeSpec } from './shell/BladeStrip'
import { bladeKeys, focusAfterChange, parseBladeKey, type BladeKey } from './shell/blades'
import { CrumbProvider } from './shell/CrumbProvider'
import { StatusHost, StatusProvider } from './blades/shared/status'
import { useGlobalKeys } from './shell/keys'
import { moveFocus } from './shell/strip.logic'
import { TopBar } from './shell/TopBar'
import { useStoreStatus } from './shell/useStoreStatus'
import { Banner } from './ui/Banner'
import { lazy, Suspense } from 'react'

type BladeProps = { width: number; compact: boolean; index: number }
const BLADES: Record<BladeLevel, { label: string; Cmp: (p: BladeProps) => React.ReactNode }> = {
  explorer: { label: 'Sessions', Cmp: ExplorerBlade },
  session: { label: 'Session', Cmp: SessionBlade },
  review: { label: 'Review', Cmp: ScopeReviewBlade },
  turn: { label: 'Turn', Cmp: TurnBlade },
  agent: { label: 'Agent', Cmp: AgentBlade },
  detail: { label: 'Detail', Cmp: DetailBlade },
}

// The icon sheet and the pattern gallery are development pages: `import.meta.env.DEV` is false in a product build, so the branch and the module are dropped.
const DEV_PAGES = import.meta.env.DEV
  ? { icons: lazy(() => import('./dev/IconSheet')), patterns: lazy(() => import('./dev/Patterns')) }
  : null

function Shell() {
  const url = useUrlState()
  const nav = useNav()
  const { status, error, banner } = useStoreStatus()
  const keys = bladeKeys(url)
  const keysJoined = keys.join('|')
  const [focusKey, setFocusKey] = useState<BladeKey>(keys[keys.length - 1])
  const prevKeys = useRef(keys)
  const [paletteOpen, setPaletteOpen] = useState(false)

  useEffect(() => {
    const prev = prevKeys.current
    setFocusKey((cur) => focusAfterChange(prev, keys, cur) as BladeKey)
    prevKeys.current = keys
    // keysJoined is the dependency that matters; `keys` is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysJoined])

  const blades: BladeSpec[] = useMemo(
    () =>
      keysJoined.split('|').map((k) => {
        const { level, index } = parseBladeKey(k)
        const { label, Cmp } = BLADES[level]
        return { key: k, label, render: (width: number, compact: boolean) => <Cmp width={width} compact={compact} index={index ?? 0} /> }
      }),
    [keysJoined],
  )

  // Back closes the rightmost blade because opening pushed a history entry (EXP-76); Esc and crumbs use replace.
  const closeTo = useCallback((index: number) => nav.closeTo(keysJoined.split('|')[index] as BladeKey), [nav, keysJoined])
  useGlobalKeys({
    bladeKeys: keys,
    focusKey,
    setFocusIndex: (delta) => setFocusKey(keys[moveFocus(keys.length, keys.indexOf(focusKey), delta)]),
    closeRightmost: () => closeTo(keys.length - 2),
    togglePalette: () => setPaletteOpen((o) => !o),
  })

  return (
    <div className="flex h-full flex-col">
      <TopBar blades={blades} onCloseTo={closeTo} onPalette={() => setPaletteOpen((o) => !o)} status={status} error={error} />
      {banner ? <Banner kind={banner} /> : null}
      <BladeStrip blades={blades} focusKey={focusKey} onFocus={(k) => setFocusKey(k as BladeKey)} />
      <StatusHost sessionOpen={keys.includes('session')} />
      <PaletteHost open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  )
}

export default function App() {
  const dev = new URLSearchParams(window.location.search).get('dev')
  const Dev = DEV_PAGES && (dev === 'icons' || dev === 'patterns') ? DEV_PAGES[dev] : null
  if (Dev) {
    return (
      <Suspense fallback={null}>
        <Dev />
      </Suspense>
    )
  }
  return (
    <CrumbProvider>
      <StatusProvider>
        <Shell />
      </StatusProvider>
    </CrumbProvider>
  )
}
