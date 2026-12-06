// 手機「多個連結」的網址清單抽屜（#2737）：看遠端終端時，按鍵區第二列的網址長鈕在畫面上有兩個以上網址時，按了從下方升起的那個抽屜（外觀是 m.html 現有的 .m-ops）。
// 開關：開＝推一筆瀏覽記錄（nav.sheet === 'urls'，同用量抽屜、看大圖那一套），系統返回鍵／點遮罩／取消鈕＝退掉那一筆（只關抽屜、留在同一個對話）。
// 內容讀 ChatPane 回傳的 urlRow（它有那幅遠端畫面），點某一列交回 ChatPane 的 openLogin（它先用 findLoginUrls 再驗一次才開）。
// nav、go、fourthNav 由 m.js 傳進來（不在這裡 import boot.mjs），單元測試才能掛真的導覽（createMobileNav）來驗返回鍵。
import { urlsNav } from '../../lib/mobile/mobile.mjs'
import { KEYS_TEXT } from '../../lib/term/term-keys.mjs'
import { CONFIRM_NO_DEFAULT } from '../../lib/core/ui-kit.mjs'

// 標題在 KEYS_TEXT；「取消」用共用的那一個（CONFIRM_NO_DEFAULT），不另寫一份
export const URLS_TEXT = Object.freeze({ title: KEYS_TEXT.urlSheetTitle, cancel: CONFIRM_NO_DEFAULT })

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
  watch(() => nav.sheet, s => { if (s !== 'urls') closing = false })
  function openUrls() { if (nav.sheet || fourthNav.busy() || !urlsSheetView.value) return; closing = false; go(urlsNav()) }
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
  // 換了對話對象、畫面上的網址變成不到兩個、遠端畫面結束（按鍵區收起）：自動收起
  watch(urlsSheetView, v => { if (!v) closeUrls() })
  watch(() => chatFriend.value?.id, () => closeUrls())
  return { urlsSheetView, openUrls, closeUrls, pickUrlsRow, URLS_TEXT }
}
