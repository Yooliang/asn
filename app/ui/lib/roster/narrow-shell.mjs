// 窄殼（電腦的窄視窗、手機）要有的最少狀態，以及寬度跨過窄版門檻時怎麼處理（#3180 階段 1，總單 #3179）。
// 純邏輯，不碰 DOM、不碰 Tauri；電腦與手機共用。窄版的判斷沿用 merge.mjs 的 singlePane／isNarrow，不另寫門檻。
//
// 最少狀態只有四樣：
//   narrow   現在是不是窄版（一次只顯示一個窗格）
//   selected 目前選中的夥伴（好友或群組的 id；'' 是沒有）
//   column   窄版時顯示哪一欄：''（並排，不是窄版）、'list'（名單）、'chat'（對話）
//   tab      窄版分頁：list（夥伴）、chats（對話）、me（設定）、notice（通知），就是手機底部那四個分頁（lib/mobile/mobile.mjs 的 TABS）
import { isNarrow, singlePane } from './merge.mjs'
import { HOME_TAB, normalizeTab } from '../mobile/mobile.mjs'
import { panelKindOf } from '../settings/panels.mjs'
import { normalizeCatKey } from '../settings/settings-cats.mjs'

// 由現在的輸入算出窄殼狀態。active＝目前分頁的夥伴 id、hasTabs＝有沒有開著的對話分頁、showList＝使用者按了「返回名單」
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

export function panelCarryOver({ before, now, active, panel }) {
  if (before !== '' || now === '') return null
  const kind = panelKindOf(active)
  if (kind === 'guide') return { kind: 'guide' }
  if (kind !== 'setting') return null
  const cat = normalizeCatKey(String(panel?.setting ?? ''))
  return cat ? { kind: 'setting', cat } : { kind: 'none' }
}
