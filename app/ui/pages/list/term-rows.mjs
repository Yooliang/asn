import { plain } from '../../lib/chat/text.mjs'
import { isNarrow } from '../../lib/roster/merge.mjs'
import { keepOnlyView, narrowRosterPlan } from '../../lib/roster/narrow-phone-frame.mjs'
import { termsOnPage, withTermGroup } from '../../lib/roster/term-group.mjs'
import { termRoster } from './ads-terms.mjs'
import { computed } from './boot.mjs'
import { dims, ui, win } from './core-roster.mjs'
import { info, skin } from './startup-prefs.mjs'

export function withTermRows(page) {
  const { tab, query, isDevice, onlyView, onlyOptions, partnerGroups } = page
  const termsHere = computed(() => {
    const narrow = isNarrow({ mode: ui.mode, width: win.width })
    if (!narrow && !isDevice.value) return []
    const { flat, tabKey } = narrowRosterPlan({ narrow, skin: skin.value, tabDim: dims.tabDim, groupDim: dims.groupDim, groupPicked: dims.groupPicked, tab: tab.value, only: keepOnlyView(onlyView.value, onlyOptions.value) })
    return termsOnPage(termRoster.value, { tabDim: dims.tabDim, tabKey, sortBy: dims.sortBy, searchKey: flat ? tabKey : null, query: query.value, plainText: plain })
  })
  return { ...page, partnerGroups: computed(() => withTermGroup(partnerGroups.value, termsHere.value, info.node)) }
}
