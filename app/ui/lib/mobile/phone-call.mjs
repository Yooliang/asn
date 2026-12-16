import { MOBILE_PHASE_TEXT, createMobileCall } from './mobile-call.mjs'

export function createHangUpOnBack({ history, blocked, ensureRecord }) {
  let hangUp = null, returning = false
  return {
    hold(onBack) {
      ensureRecord()
      hangUp = onBack
      return () => { if (hangUp === onBack) hangUp = null }
    },
    swallow() {
      if (returning) { returning = false; return true }
      if (!hangUp || blocked()) return false
      returning = true
      hangUp()
      history.forward()
      return true
    },
  }
}

export function createPhoneCallApi({ shell, send, reactive, log, holdBack, lang }) {
  if (!shell?.call?.available()) return null
  return {
    phaseText: MOBILE_PHASE_TEXT,
    holdBack,
    keepAwake: on => shell.keepAwake(on),
    newCall: ({ hints, friendId }) => createMobileCall({
      hints, lang, native: shell.call, reactive, log,
      send: async (text, opts) => { const r = await send(friendId(), text, opts); if (!r.ok) throw new Error(r.error || '寄信失敗') },
    }),
  }
}
