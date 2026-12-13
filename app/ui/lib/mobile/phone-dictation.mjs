import { canDictate, createMobileDictation } from './mobile-dictation.mjs'

const KEY = 'asnOverlay'

export function createOverlayBack(history) {
  let current = null
  const hold = onBack => {
    history.pushState({ ...history.state, [KEY]: true }, '')
    const mine = { onBack, released: false }
    current = mine
    return () => {
      if (current !== mine) return
      if (history.state?.[KEY]) {
        mine.released = true
        history.back()
      } else current = null
    }
  }
  const take = state => {
    const held = current
    if (!held || state?.[KEY]) return false
    current = null
    if (!held.released) held.onBack()
    return true
  }
  return { hold, take }
}

export function createPhoneDictApi({ shell, holdBack, reactive, log }) {
  if (!canDictate(shell?.call)) return null
  return {
    newDictation: ({ hints, onText } = {}) => createMobileDictation({ hints, onText, native: shell.call, reactive, log }),
    holdBack,
    keepAwake: on => shell.keepAwake(on),
  }
}
