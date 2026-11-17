import { agentBladeKey } from '../../shell/blades'
import { useCrumb } from '../../shell/crumbs'
import { useEscape } from '../../shell/keys'
import { useNav } from '../../state/nav'
import { useUrlState } from '../../state/url'

/**
 * The agent blade (T1148): one engagement, stacked after the turn and before the detail. Slice 2 draws only the
 * engagement id under its key; slice 3 replaces the body with the engagement's rows.
 */
export function AgentBlade({ width, compact, index }: { width: number; compact: boolean; index: number }) {
  void width
  void compact
  const url = useUrlState()
  const nav = useNav()
  const id = url.ag[index]
  if (id === undefined) throw new Error(`agent blade ${index} is not in ag`)
  const key = agentBladeKey(index)
  useCrumb(key, id)
  useEscape(key, () => {
    nav.closeTo(index === 0 ? 'turn' : agentBladeKey(index - 1))
    return true
  })
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 px-6 pb-3 pt-4">
        <h1 className="m-0 text-lead font-semibold text-ink1">Agent</h1>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        <p className="m-0 text-body text-ink2">{id}</p>
      </div>
    </div>
  )
}
