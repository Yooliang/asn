import { canDictate, createMobileDictation } from './mobile-dictation.mjs'
import { createSheetHold } from './sheet-back.mjs'

export const createVoiceHold = ({ nav, push, gate }) => createSheetHold({ record: 'voice', nav, push, gate })

export function createPhoneDictApi({ shell, reactive, log, lang }) {
  if (!canDictate(shell?.call)) return null
  return {
    newDictation: ({ hints, onText } = {}) => createMobileDictation({ hints, onText, lang, native: shell.call, reactive, log }),
    keepAwake: on => shell.keepAwake(on),
  }
}
