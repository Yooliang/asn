// 手機「多個連結」的網址清單抽屜（#2737）：看遠端終端時，按鍵區第二列的網址長鈕在畫面上有兩個以上網址時，按了從下方升起的那個抽屜（外觀是 m.html 現有的 .m-ops）。
// 開關：開＝推一筆瀏覽記錄（nav.sheet === 'urls'，同用量抽屜、看大圖那一套），系統返回鍵／點遮罩／取消鈕＝退掉那一筆（只關抽屜、留在同一個對話）。
// 內容讀 ChatPane 回傳的 urlRow（它有那幅遠端畫面），點某一列交回 ChatPane 的 openLogin（它先用 findLoginUrls 再驗一次才開）。
// nav、go、fourthNav 由 m.js 傳進來（不在這裡 import boot.mjs），單元測試才能掛真的導覽（createMobileNav）來驗返回鍵。
import { urlsNav } from '../../lib/mobile/mobile.mjs'
import { KEYS_TEXT } from '../../lib/term/term-keys.mjs'
import { CONFIRM_NO_DEFAULT } from '../../lib/core/ui-kit.mjs'

// 標題在 KEYS_TEXT；「取消」用共用的那一個（CONFIRM_NO_DEFAULT），不另寫一份
export const URLS_TEXT = Object.freeze({ title: KEYS_TEXT.urlSheetTitle, cancel: CONFIRM_NO_DEFAULT })
// 自動收起時最多等幾輪導覽結束（見 autoClose）：每一輪都是一次真的導覽結束，不是計時輪詢；用完就不再等
export const AUTO_CLOSE_WAITS = 3

export function useUrlsSheet({ chatFriend, chatPaneEl, nav, go, fourthNav }) {
  const { computed, watch } = Vue
  // 抽屜要顯示的清單：按鍵區真的顯示著、而且畫面上有兩個以上網址才有值（一個網址長鈕直接開、沒有網址沒有長鈕、遠端畫面結束按鍵區就收起）
  const urlsSheetView = computed(() => {
    const pane = chatPaneEl.value
    const r = pane?.keyRowShown === true ? pane.urlRow : null
    return r?.kind === 'many' ? r : null
  })
  // history.back 是非同步的：退那一筆之前 nav.sheet 還是 'urls'。closing＝已經叫了退、等記錄退完（nav.sheet 離開 'urls'）才算收起，
  // 這中間再按（連點某一列、點遮罩又點取消、自動收起撞上手點）不能再退一次，否則會多退一筆、把人退出對話，也不能把網址開兩次
  let closing = false
  // 這個抽屜是替哪一位開的（從 openUrls 開的當下記下來，抽屜離開 'urls' 就清回 null）：換了對話對象，抽屜就過時了。
  // null＝不是從 openUrls 進來的狀態（例如瀏覽記錄前進／重整後還原的那一筆），沒有「替誰開的」可比，不用對象判過時
  let openedFor = null
  watch(() => nav.sheet, s => { if (s !== 'urls') { closing = false; openedFor = null } })
  function openUrls() { if (nav.sheet || fourthNav.busy() || !urlsSheetView.value) return; closing = false; openedFor = chatFriend.value?.id; go(urlsNav()) }
  // 回 true＝這次真的叫了退記錄；false＝抽屜沒開著、已經在收、或導覽還在忙（不動作）
  function closeUrls() {
    if (closing || nav.sheet !== 'urls' || fourthNav.busy()) return false
    closing = true
    history.back()
    return true
  }
  // 點某一列：先收起（退掉那一筆記錄，popstate 之後才真的關）再開那個網址；openLogin 是同步呼叫、只開一次，不等記錄退完。
  // 沒能收起（已經在收、導覽忙）就不開，避免連點開兩次
  function pickUrlsRow(it) { if (closeUrls()) chatPaneEl.value?.openLogin?.(it) }
  // 抽屜開著、但它的來源沒了或換了對象＝過時：畫面上的網址變成不到兩個、遠端畫面結束（按鍵區收起）、換了對話對象
  const stale = () => nav.sheet === 'urls' && (!urlsSheetView.value || (openedFor !== null && chatFriend.value?.id !== openedFor))
  // 過時就自動收起。導覽正忙時 closeUrls 不動作，這時抽屜因為來源沒了早已看不見，沒有人會再來點它，那一筆 'urls' 記錄就會留著（要多按一次返回鍵才消）；
  // 所以忙的時候等導覽結束（whenSettled，不是計時輪詢）再看一次，最多等 AUTO_CLOSE_WAITS 輪。
  // 等的期間抽屜被合法重新打開、或已經被別條路收掉，stale 就不成立，不會誤收那個新開的。
  // autoWaiting＝已經有一個等待掛著：來源連續變動（watch 連續觸發）時不再疊新的一條，不然 whenSettled 的次數會超過 AUTO_CLOSE_WAITS
  let autoWaiting = false
  function autoClose(left = AUTO_CLOSE_WAITS) {
    if (!stale() || closing || closeUrls()) return
    if (left > 0 && !autoWaiting) { autoWaiting = true; void fourthNav.whenSettled().then(() => { autoWaiting = false; autoClose(left - 1) }) }
  }
  watch([urlsSheetView, () => chatFriend.value?.id], () => autoClose())
  return { urlsSheetView, openUrls, closeUrls, pickUrlsRow, URLS_TEXT }
}
