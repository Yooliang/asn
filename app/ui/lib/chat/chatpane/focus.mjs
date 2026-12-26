// 對話區：把游標放回輸入框（#2479 清債）。pane-compose／pane-photo／pane-talk 原本各自寫 `composeEl.value && composeEl.value.focus()`。
// composeEl 是輸入框的 ref；還沒掛上就什麼都不做。Vue 用全域那份，到呼叫時才取（node 測試載入這個檔時不需要 Vue）。

/** 馬上放（畫面剛掛上時用）。 */
export const focusComposeNow = composeEl => composeEl.value && composeEl.value.focus()

/** 等下一輪畫面更新後再放：剛收起的表情盤、回覆列、標註層都先拿掉了，游標才不會被搶走。 */
export const focusCompose = composeEl => { Vue.nextTick(() => focusComposeNow(composeEl)) }

/** 清掉一個「暫時的狀態」（標註中的圖、要回覆的那則）再回到輸入框：取消標註、取消回覆共用。 */
export const clearAndFocus = (st, composeEl) => { st.value = null; focusCompose(composeEl) }

/**
 * 開對話時（掛載自動聚焦，#8307）：觸控裝置不聚焦，先看訊息，點輸入框才升鍵盤；
 * 電腦版照舊把游標放進輸入框。觸控判準沿用既有平台屬性（data-input，見 shells/platform-attrs.mjs
 * 的 webAttrs／ATTRS_ANDROID），屬性還沒寫上時退回同一條粗指標判準（pointer: coarse）。
 * 只給掛載自動聚焦用；送出、引用回覆等使用者操作後的聚焦仍走 focusCompose／focusComposeNow，不受影響。
 * 回傳有沒有真的聚焦。
 */
export function focusComposeOnOpen(composeEl, win = globalThis) {
  const touch = win?.document?.documentElement?.dataset?.input === 'touch'
    || win?.matchMedia?.('(pointer: coarse)')?.matches === true
  if (touch) return false
  focusComposeNow(composeEl)
  return !!composeEl.value
}
