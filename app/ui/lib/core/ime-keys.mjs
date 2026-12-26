const pickingWord = e => !!e && (e.isComposing === true || e.keyCode === 229)
const inTerminal = el => typeof el?.closest === 'function' && !!el.closest('.xterm')

export function guardImeKeys(target) {
  target.addEventListener('keydown', e => { if (pickingWord(e) && !inTerminal(e.target)) e.stopImmediatePropagation() }, true)
}
