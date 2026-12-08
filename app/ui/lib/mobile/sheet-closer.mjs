// 手機底部抽屜的收起（#2799）：抽屜開著＝一筆瀏覽記錄（nav.sheet === 名字），收起＝把那一筆退掉（history.back，非同步，等 popstate 回來才算收起）。
// 這裡管三件事，所有「用 nav.sheet 開、用返回記錄收」的底部抽屜共用，不各寫一份：
//   ① 使用者或程式要收起（close）：已經叫了退、還在等 popstate 時不能再退一次；
//   ② 抽屜過時就自動收起（autoClose）：來源沒了、或換了對話對象；
//   ③ 自動收起撞上導覽正忙：等導覽結束再補收，不留一筆沒有畫面的記錄。
// 建立時向導覽登記自己：導覽要收這個抽屜（離線名單開著時點底部分頁）也走這一支，才認得「已經在收」（#2836）。
// 做法逐字照「多個連結」抽屜（ui/pages/m/use-urls-sheet.mjs，#2737／#2791）；那一份剛合併，這張先不動它，之後再併進來，所以兩邊的行為要保持一樣。
// 用全域 Vue 的 watch（跟 use-urls-sheet 一樣，在函式裡才取，模組載入時不需要 Vue），所以要在 setup 裡或掛得到 Vue 的地方呼叫。
// nav、fourthNav 由呼叫端給（不在這裡 import boot.mjs），單元測試才能掛真的導覽（createMobileNav）來驗返回鍵。

// 自動收起時最多等幾輪導覽結束（見 autoClose）：每一輪都是一次真的導覽結束，不是計時輪詢；用完就不再等。
// 與 use-urls-sheet.mjs 的 AUTO_CLOSE_WAITS 同值，urls 日後併進來時合成一個
export const SHEET_CLOSE_WAITS = 3

/**
 * @param {object} o
 * @param {string} o.sheet 這個抽屜在 nav.sheet 裡的值（'urls'｜'usage'｜'offline'）
 * @param {{ sheet: string }} o.nav 畫面用的導覽狀態（reactive）
 * @param {{ busy: () => boolean, whenSettled: () => Promise<void> }} o.fourthNav 導覽（busy＝正在退記錄、等 popstate）
 * @param {() => (string | undefined)} o.who 目前對話對象的 id
 * @param {() => boolean} o.gone 抽屜的來源沒了（例如沒有用量可看、名單變空）
 * @returns {{ close: () => boolean, autoClose: (left?: number) => void, isClosing: () => boolean }}
 */
export function createSheetCloser({ sheet, nav, fourthNav, who, gone }) {
  const { watch } = Vue
  // history.back 是非同步的：退那一筆之前 nav.sheet 還是這個名字。closing＝已經叫了退、等記錄退完（nav.sheet 離開這個名字）才算收起，
  // 這中間再按（連點、點遮罩又點取消、自動收起撞上手點）不能再退一次，否則會多退一筆、把人退出對話
  let closing = false
  // 這個抽屜是替哪一位開的：抽屜一出現（nav.sheet 變成這個名字，不管是按鈕開的、瀏覽記錄前進、或重整後還原的那一筆）就記下當時的對話對象，
  // 離開這個名字就清回 null（＝沒開著）。換了對話對象，抽屜就過時了。由 nav.sheet 的變化來記，呼叫端不用在每個開的地方補一行，也就不會有漏補的路徑；
  // 重整後還原的那一筆當時還沒有對象（undefined），之後對象載入＝換了對象，照樣收起（跟這張以前「換對象就收」的行為一樣）
  let openedFor = null
  watch(() => nav.sheet, s => { if (s !== sheet) { closing = false; openedFor = null } else if (openedFor === null) openedFor = who() }, { immediate: true, flush: 'sync' })   // sync：nav.sheet 一變就記，不等下一輪更新（那之間對象若剛好也換了，會把新對象記成「替他開的」）
  // 回 true＝這次真的叫了退記錄；false＝抽屜沒開著、已經在收、或導覽還在忙（不動作）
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
  fourthNav.useSheetCloser?.(sheet, closer)
  return closer
}
