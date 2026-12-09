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

// 由現在的輸入算出窄殼狀態。active＝目前分頁的夥伴 id、hasTabs＝有沒有開著的對話分頁、showList＝使用者按了「返回名單」
export function narrowShell({ mode, width, active, hasTabs, showList, tab }) {
  const column = singlePane({ mode, width, hasTabs, showList })
  return { narrow: column !== '', selected: typeof active === 'string' ? active : '', column, tab: normalizeTab(tab) }
}

// 寬度變了，存著的狀態 st＝{ selected, showList, tab } 怎麼辦：
//   跨過窄版門檻（並排⇄單欄）：只留選中的夥伴，其餘（回到名單的旗標、窄版分頁）一律回到預設
//   沒跨過門檻：原樣不動
// 回新的物件，不改傳入的。from／to＝變寬度前、後的視窗寬度
// 目前只有測試在叫：呼叫端要到階段 3a（電腦窄版版面真的在門檻切換）與階段 5（手機換根畫面）才有（追蹤單 #3206）。
// 接的那一張要同步改 app/test/ui/narrow-shell.test.mjs 裡電腦端那支守門（電腦端的 resize 監聽只更新 win.width、不叫它）
export function resizeState(st, { mode, from, to }) {
  const kept = { selected: typeof st?.selected === 'string' ? st.selected : '', showList: Boolean(st?.showList), tab: normalizeTab(st?.tab) }
  if (isNarrow({ mode, width: from }) === isNarrow({ mode, width: to })) return kept
  return { selected: kept.selected, showList: false, tab: HOME_TAB }
}
