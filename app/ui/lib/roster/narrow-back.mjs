// 電腦窄版的返回（#3181 階段 3a 的 4b，總單 #3179）：名單是底層，從名單進對話推一筆瀏覽記錄，系統的返回（滑鼠側鍵、Alt+←）與畫面上的「‹ 名單」都退掉那一筆回到名單。
// 並排（寬版）不用瀏覽記錄：寬度跨過窄版門檻時留在記錄裡的那一筆不再有意義，之後收到的 popstate 一律不動畫面，只更新「有沒有推過」。
// 不碰 DOM、不認識任何一頁的狀態：history、窄不窄、現在顯示哪一欄、切欄都由呼叫端給（node 測試用假的）；
// 「退完才做下一步」的等待用 lib/core/history-gate.mjs（手機的分頁導覽也用同一份）。
import { createHistoryGate } from '../core/history-gate.mjs'

// 推進記錄的狀態值：用來認出「這一筆是窄版對話」，不是別的東西推的
export const NARROW_CHAT = 'narrow-chat'
const KEY = 'asnNarrow'
const isChatState = s => s?.[KEY] === NARROW_CHAT

/**
 * 電腦窄版的返回記錄：進對話推一筆瀏覽記錄、返回退掉它、寬度跨過窄版門檻後的 popstate 不動畫面（#3181 4b）
 * @param {object} o
 * @param {{ pushState: Function, back: Function, state: any }} o.history 瀏覽記錄（真的 window.history 或測試用的假的）
 * @param {() => boolean} o.isNarrow 現在是不是窄版（一次只顯示一個窗格）
 * @param {() => string} o.column 現在顯示哪一欄：'list'、'chat'，並排是 ''
 * @param {() => boolean} o.hasChat 有沒有開著的對話分頁（前進時才知道有東西可以切過去）
 * @param {() => void} o.showList 切到名單
 * @param {() => void} o.showChat 切到對話
 */
export function createNarrowBack({ history, isNarrow, column, hasChat, showList, showChat, setSheet = () => {} }) {
  const gate = createHistoryGate(history)
  // 瀏覽記錄上現在是不是有推過的那一筆（最多一筆：進對話時沒推過才推，退回名單時退掉）
  let pushed = isChatState(history.state)

  // 進對話：切到右邊；窄版而且還沒推過就推一筆。已經推過（例如對話都關光、名單又開新對話）不再疊一筆。
  // 正在退記錄時先等退完再進，不然退完的 popstate 會把剛進的對話又切回名單
  function enter() {
    if (gate.busy()) { void gate.whenSettled().then(enter); return }
    showChat()
    if (isNarrow() && !pushed) { history.pushState({ [KEY]: NARROW_CHAT }, ''); pushed = true }
  }

  // 返回名單：推過那一筆就退掉它，等 popstate 回來才切到名單（退之前畫面不動，退完才動）；沒推過（並排時推的、重開後就在對話、跨過門檻重設）就直接切
  function back() {
    if (gate.busy()) return
    if (!isNarrow() || !pushed) { showList(); return }
    gate.back({ list: true })
  }

  let sheetPushed = false
  function pushSheet(record) {
    if (gate.busy() || !isNarrow()) return false
    history.pushState(pushed ? { [KEY]: NARROW_CHAT, asnNarrowSheet: record } : { asnNarrowSheet: record }, '')
    sheetPushed = true
    setSheet(record)
    return true
  }

  // 瀏覽記錄走到別筆（popstate）：state 是走到的那一筆的狀態
  function onPop(state) {
    const then = gate.take()
    const fromSheet = sheetPushed
    sheetPushed = false
    setSheet('')
    pushed = isChatState(state)
    if (isNarrow()) {
      if (then?.list) showList()
      else if (!pushed && column() === 'chat' && !fromSheet) showList()   // 系統的返回鍵
      else if (pushed && column() === 'list' && hasChat()) showChat()   // 系統的前進鍵
    }
    gate.settle()
  }

  return { enter, back, onPop, pushSheet, pushed: () => pushed, busy: gate.busy, whenSettled: gate.whenSettled }
}
