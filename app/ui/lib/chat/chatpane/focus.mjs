export const focusComposeNow = composeEl => composeEl.value && composeEl.value.focus()

export const focusCompose = composeEl => { Vue.nextTick(() => focusComposeNow(composeEl)) }

export const clearAndFocus = (st, composeEl) => { st.value = null; focusCompose(composeEl) }

export function focusComposeOnOpen(composeEl, win = globalThis) {
  const input = win?.document?.documentElement?.dataset?.input
  const touch = input ? input === 'touch' : win?.matchMedia?.('(pointer: coarse)')?.matches === true
  if (touch) return false
  focusComposeNow(composeEl)
  return !!composeEl.value
}
