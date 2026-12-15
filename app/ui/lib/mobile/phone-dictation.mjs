import { canDictate, createMobileDictation } from './mobile-dictation.mjs'
import { bindSheetBack } from './sheet-back.mjs'

export function createVoiceHold({ nav, push, gate }) {
  const held = Vue.ref(false)
  let close = null
  const sheet = bindSheetBack({ record: 'voice', nav, push, gate, isOpen: () => held.value, onBack: () => close?.() })
  return onBack => {
    if (!sheet.open()) return null
    close = onBack
    held.value = true
    return () => { close = null; held.value = false }
  }
}

export function createPhoneDictApi({ shell, reactive, log, lang }) {
  if (!canDictate(shell?.call)) return null
  return {
    newDictation: ({ hints, onText } = {}) => createMobileDictation({ hints, onText, lang, native: shell.call, reactive, log }),
    keepAwake: on => shell.keepAwake(on),
  }
}
