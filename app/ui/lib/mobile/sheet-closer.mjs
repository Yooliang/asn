export const SHEET_CLOSE_WAITS = 3

export function createSheetCloser({ sheet, nav, fourthNav, who, gone }) {
  const { watch } = Vue
  let closing = false
  let openedFor = null
  watch(() => nav.sheet, s => { if (s !== sheet) { closing = false; openedFor = null } else if (openedFor === null) openedFor = who() }, { immediate: true, flush: 'sync' })
  function close() {
    if (closing || nav.sheet !== sheet || fourthNav.busy()) return false
    closing = true
    history.back()
    return true
  }
  // 抽屜開著、但它的來源沒了或換了對象＝過時
  const stale = () => nav.sheet === sheet && (gone() || (openedFor !== null && who() !== openedFor))   // openedFor 為 null 只會在 watch 還沒跑到的瞬間，不當過時
  // 過時就自動收起。導覽正忙時 close 不動作，這時抽屜因為來源沒了早已看不見，沒有人會再來點它，那一筆記錄就會留著（要多按一次返回鍵才消）；
  // 所以忙的時候等導覽結束（whenSettled，不是計時輪詢）再看一次，最多等 SHEET_CLOSE_WAITS 輪。
  // 等的期間抽屜被合法重新打開、或已經被別條路收掉，stale 就不成立，不會誤收那個新開的。
  // autoWaiting＝已經有一個等待掛著：來源連續變動（watch 連續觸發）時不再疊新的一條，不然 whenSettled 的次數會超過 SHEET_CLOSE_WAITS
  let autoWaiting = false
  function autoClose(left = SHEET_CLOSE_WAITS) {
    if (!stale() || closing || close()) return
    if (left > 0 && !autoWaiting) { autoWaiting = true; void fourthNav.whenSettled().then(() => { autoWaiting = false; autoClose(left - 1) }) }
  }
  const closer = { close, autoClose, isClosing: () => closing }
  return closer
}
