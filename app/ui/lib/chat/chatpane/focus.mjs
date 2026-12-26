// 對話區：把游標放回輸入框（#2479 清債）。pane-compose／pane-photo／pane-talk 原本各自寫 `composeEl.value && composeEl.value.focus()`。
// composeEl 是輸入框的 ref；還沒掛上就什麼都不做。Vue 用全域那份，到呼叫時才取（node 測試載入這個檔時不需要 Vue）。

/** 馬上放（畫面剛掛上時用）。 */
export const focusComposeNow = composeEl => composeEl.value && composeEl.value.focus()

/** 等下一輪畫面更新後再放：剛收起的表情盤、回覆列、標註層都先拿掉了，游標才不會被搶走。 */
export const focusCompose = composeEl => { Vue.nextTick(() => focusComposeNow(composeEl)) }

export const clearAndFocus = (st, composeEl) => { st.value = null; focusCompose(composeEl) }

export function focusComposeOnOpen(composeEl, win = globalThis) {
  const input = win?.document?.documentElement?.dataset?.input
  const touch = input ? input === 'touch' : win?.matchMedia?.('(pointer: coarse)')?.matches === true
  if (touch) return false
  focusComposeNow(composeEl)
  return !!composeEl.value
}
