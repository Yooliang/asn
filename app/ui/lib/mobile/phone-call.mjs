import { MOBILE_PHASE_TEXT, createMobileCall } from './mobile-call.mjs'

export function createHangUpOnBack({ history, blocked, ensureRecord, restores = () => true }) {
  let hangUp = null, returning = false
  return {
    hold(onBack) {
      const release = ensureRecord()
      hangUp = onBack
      return () => {
        if (hangUp !== onBack) return
        hangUp = null
        if (typeof release === 'function') release()
      }
    },
    swallow() {
      if (returning) { returning = false; return true }
      if (!hangUp || blocked()) return false
      const restore = restores()
      returning = restore
      hangUp()
      if (restore) history.forward()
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
