export const BLANK_WAIT_MS = 800
const isBlank = el => !el.children.length && !el.textContent.trim()

export function guardBlankScreen(el, { wait = BLANK_WAIT_MS } = {}) {
  const hint = el.parentElement.querySelector('.boot-fail')
  if (!hint) return
  let timer = 0
  const settle = () => {
    const blank = isBlank(el)
    hint.style.animationDelay = blank ? '0s' : ''
    el.toggleAttribute('v-cloak', blank)
  }
  const { MutationObserver } = el.ownerDocument.defaultView
  new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(settle, wait) }).observe(el, { childList: true })
}
