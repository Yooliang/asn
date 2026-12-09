// 電腦窄版的「借第 4 格」內頁接縫（#3181 階段 3 的接縫，3b 設定子頁與 3c 通知內頁共用；總單 #3179）。
// 擁有者 12-10：內頁不開新畫面、不另開返回列或分頁列——借用右邊第 4 個分頁位置（平時是「通知」），那格的分頁字暫時換成內頁標題，
// 內容在下面，左上返回箭頭退一層；切到別的分頁就先退掉內頁佔的記錄、內容留著，3 分鐘沒回來、或這段時間有新通知進來，第 4 格變回「通知」。
// 規則、頁面描述、標題、計時都直接用手機現有的（lib/mobile/mobile-fourth.mjs 的 openFourth／pageLayers／fourthExpired…），不另抄一份；
// 這裡只補電腦窄版自己的一件事：內頁的每一層在瀏覽記錄裡各占一筆（和手機的分頁導覽同一套規則），退記錄用共用的等待閘（lib/core/history-gate.mjs，4a）。
//
// 不碰 DOM、不認識任何一頁的畫面：history、窄不窄、現在顯示哪一欄、切到名單、時鐘都由呼叫端給（node 測試用假的）。
// 狀態 st（呼叫端給響應式物件）：fourth＝內頁（{ page, leftAt }）或 null；viewing＝現在正在看它。
// 限制：只在名單欄打開（內頁蓋住的是名單欄；對話欄開著時不能開，回 false）。
import { FOURTH_SLOT } from '../mobile/mobile.mjs'
import { fourthExpired, fourthOnNotice, normalizePage, pageLayers, pageTabName } from '../mobile/mobile-fourth.mjs'
import { pageTitle } from '../mobile/mobile-nav.mjs'
import { createHistoryGate } from '../core/history-gate.mjs'

// 推進記錄的狀態值：認出「這一筆是窄版內頁的第幾層」（depth 從 1 起算）
export const NARROW_PAGE = 'narrow-page'
const KEY = 'asnNarrow'
const record = depth => ({ [KEY]: NARROW_PAGE, depth })
const depthOf = s => (s?.[KEY] === NARROW_PAGE && Number.isInteger(s.depth) && s.depth > 0 ? s.depth : 0)

// 名單頁每隔多久看一次「內頁離開超過 3 分鐘了沒」（3 分鐘本身是手機的 FOURTH_KEEP_MS，這裡只是多久檢查一次）
export const FOURTH_CHECK_MS = 15_000

export const narrowFourthState = () => ({ fourth: null, viewing: false })

// 第 4 格上的字：有內頁寫內頁的標題（進階設定的某一家等維持上一層的名字，用 pageTabName），沒有就是 null（照原本的「通知」）
export const narrowFourthLabel = (fourth, titleOf = pageTitle) => (fourth?.page ? pageTabName(fourth.page) || titleOf(fourth.page) : null)

/**
 * @param {object} o
 * @param {{ pushState: Function, replaceState: Function, back: Function, go: Function, state: any }} o.history
 * @param {object} o.st 狀態：{ fourth, viewing }（響應式物件，這裡直接寫）
 * @param {() => boolean} o.isNarrow 現在是不是窄版
 * @param {() => string} o.column 窄版現在顯示哪一欄：'list'、'chat'，並排是 ''
 * @param {() => void} o.showList 切到名單欄
 * @param {() => number} [o.now]
 */
export function createNarrowFourth({ history, st, isNarrow, column, showList, now = () => Date.now() }) {
  const gate = createHistoryGate(history)
  // 內頁現在在瀏覽記錄上占幾筆（只有正在看它時才有）
  let held = 0

  // 把內頁的每一層推進記錄並切過去
  function show() {
    const layers = pageLayers(st.fourth?.page)
    if (!layers.length) return false
    for (let i = 1; i <= layers.length; i++) history.pushState(record(i), '')
    held = layers.length
    st.fourth = { ...st.fourth, leftAt: 0 }
    st.viewing = true
    return true
  }

  // 退完記錄後接著做的事 then：close＝收起內頁、page＝改開另一個內頁、run＝呼叫端要做的事
  function finish(then) {
    if (then.close) st.fourth = null
    if (then.page) { st.fourth = { page: then.page, leftAt: 0 }; show() }
    if (then.run) then.run()
  }

  // 離開內頁（切到別的分頁、進對話、改開別的內頁）：先退掉它占的記錄，退完才做 then；沒在看內頁就直接做
  function leave(then = {}) {
    if (gate.busy()) return false
    if (!st.viewing || held < 1) { st.viewing = false; held = 0; finish(then); return true }
    gate.go(then, -held)
    return true
  }

  // 進一個內頁（描述不合法、導覽忙、不是窄版名單欄回 false）；已經在看另一個內頁就先退掉再開新的
  function open(raw) {
    const page = normalizePage(raw)
    if (!page || gate.busy() || !isNarrow() || column() !== 'list') return false
    if (st.viewing) return leave({ page })
    st.fourth = { page, leftAt: 0 }
    showList()
    return show()
  }

  // 點第 4 格切回留著的內頁（沒有內頁、已經在看、導覽忙回 false）
  function resume() {
    if (!st.fourth || st.viewing || gate.busy() || !isNarrow() || column() !== 'list') return false
    return show()
  }

  // 左上返回箭頭、系統返回：退一層（一層一筆記錄）；退到頭由 onPop 收起
  function back() {
    if (!st.viewing || gate.busy()) return false
    history.back()
    return true
  }

  // 整個收起內頁（內頁自己的「關閉」）：一次退掉它所有的記錄
  function close() {
    if (!st.viewing || gate.busy() || held < 1) return false
    history.go(-held)
    return true
  }

  // 內頁往裡走一層（指引篇目→單篇）；replace＝取代目前這層。回 false＝沒動
  function pushLayer(raw, { replace = false } = {}) {
    const page = normalizePage(raw)
    if (!page || !st.viewing || gate.busy()) return false
    if (replace && held > 1) history.replaceState(record(held), '')
    else { history.pushState(record(held + 1), ''); held++ }
    st.fourth = { ...st.fourth, page }
    return true
  }

  // 瀏覽記錄走到別筆（popstate）：state 是走到的那一筆的狀態
  function onPop(state) {
    land(depthOf(state))
    gate.settle()
  }
  function land(depth) {
    const then = gate.take()
    if (then) {   // 是我們自己退的（離開內頁）：內容留著、開始計時，再做接著的事
      held = 0
      st.viewing = false
      if (st.fourth) st.fourth = { ...st.fourth, leftAt: now() }
      finish(then)
      return
    }
    if (!isNarrow()) return   // 並排：留在記錄裡的筆數不再有意義，畫面不動
    if (st.viewing) {   // 系統返回、箭頭：退了幾層
      if (depth >= held) return
      if (depth === 0) { held = 0; st.viewing = false; st.fourth = null; return }   // 退過第一層：收起，第 4 格變回通知
      held = depth
      st.fourth = { ...st.fourth, page: pageLayers(st.fourth.page)[depth - 1] }
      return
    }
    // 系統前進：回到內頁的記錄，內容還留著就照記錄重開（沒留著就不動）
    const layers = pageLayers(st.fourth?.page)
    if (depth > 0 && layers.length >= depth && column() === 'list') {
      held = depth
      st.fourth = { ...st.fourth, page: layers[depth - 1], leftAt: 0 }
      st.viewing = true
    }
  }

  // 計時到了就收起（切頁、回到前景、計時器到點都叫）；正在看內頁時不收。回 true＝收起了
  function check(keep) {
    if (st.viewing || !fourthExpired(st.fourth, now(), keep)) return false
    st.fourth = null
    return true
  }
  // 有新通知進來：已經離開內頁就馬上把第 4 格讓回給通知；正在看內頁時不搶（紅點會亮在第 4 格）。回 true＝變回通知了
  function noticeArrived() {
    if (!st.fourth || st.viewing) return false
    st.fourth = fourthOnNotice(st.fourth)
    return st.fourth === null
  }
  // 第 4 格現在顯示內頁（不管正不正在看）時，點它就是切回內頁，不是去「通知」
  const holds = () => !!st.fourth

  return { open, resume, back, close, leave, pushLayer, onPop, check, noticeArrived, holds, held: () => held, busy: gate.busy, whenSettled: gate.whenSettled, SLOT: FOURTH_SLOT }
}
