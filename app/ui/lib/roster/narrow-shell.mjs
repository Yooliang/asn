import { isNarrow, singlePane } from './merge.mjs'
import { HOME_TAB, normalizeTab } from '../mobile/mobile.mjs'
import { panelKindOf } from '../settings/panels.mjs'
import { normalizeCatKey } from '../settings/settings-cats.mjs'

export function narrowShell({ mode, width, active, hasTabs, showList, tab }) {
  const column = singlePane({ mode, width, hasTabs, showList })
  return { narrow: column !== '', selected: typeof active === 'string' ? active : '', column, tab: normalizeTab(tab) }
}

// 寬度變了，存著的狀態 st＝{ selected, showList, tab } 怎麼辦：
//   跨過窄版門檻（並排⇄單欄）：只留選中的夥伴，其餘（回到名單的旗標、窄版分頁）一律回到預設
//   沒跨過門檻：原樣不動
// 回新的物件，不改傳入的。from／to＝變寬度前、後的視窗寬度
// 呼叫端（追蹤單 #3206，兩邊都接上才算完）：電腦名單頁已在階段 3a 接上（下面的 onDesktopResize）；手機要到階段 5（手機換根畫面）才有。
export function resizeState(st, { mode, from, to }) {
  const kept = { selected: typeof st?.selected === 'string' ? st.selected : '', showList: Boolean(st?.showList), tab: normalizeTab(st?.tab) }
  if (isNarrow({ mode, width: from }) === isNarrow({ mode, width: to })) return kept
  return { selected: kept.selected, showList: false, tab: HOME_TAB }
}

// 電腦名單頁的視窗寬度變了（階段 3a，#3181）：更新寬度，寬度跨過窄版門檻就把「返回名單」旗標回到預設（走 resizeState，不另寫規則）。
// 電腦窄版只有名單／對話兩欄的旗標（pane.showList）：選中的夥伴（ui.active）本來就不動；
// 窄版分頁（list／chats／me／notice）是手機的四個分頁，電腦的大分頁不是同一組，所以這裡不接，大分頁維持原樣。
// win＝{ width }、pane＝{ showList } 是呼叫端的響應式物件，這裡直接寫（原本的 resize 監聽也是直接寫 win.width）。
export function onDesktopResize({ win, pane, mode }, width) {
  const from = win.width
  win.width = width
  pane.showList = resizeState({ showList: pane.showList }, { mode, from, to: width }).showList
}

export function panelCarryOver({ narrow, active, panel }) {
  if (!narrow) return null
  const kind = panelKindOf(active)
  if (kind === 'guide') return { kind: 'guide' }
  if (kind !== 'setting') return null
  const cat = normalizeCatKey(String(panel?.setting ?? ''))
  return cat ? { kind: 'setting', cat } : { kind: 'none' }
}

export function carryPanelToFourth({ watch, column, ui, toList, openCat, openGuides }) {
  watch([() => column() === 'chat', () => ui.active], ([narrow, active]) => {
    const to = panelCarryOver({ narrow, active, panel: ui.panel })
    if (!to) return
    toList()
    if (to.kind === 'setting') openCat(to.cat)
    else if (to.kind === 'guide') openGuides()
  }, { immediate: true })
}
