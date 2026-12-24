import { closeChatTab } from '../roster/ctabs.mjs'
import { EXPLORE_TAB } from './explore-flag.mjs'

export function afterExplore(st, before) {
  const rest = closeChatTab(st, EXPLORE_TAB)
  if (st.active !== EXPLORE_TAB) return rest
  return { ...rest, active: !before || rest.tabs.includes(before) ? before : rest.active }
}
