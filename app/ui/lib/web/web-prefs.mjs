import { BROWSER_NOTIFY_KEY } from '../notice/browser-notify.mjs'
import { NOTIFY_KEYS, notifyFromSaved } from '../settings/prefs.mjs'
import { lastSaved, noteSaved } from '../settings/settings-changed.mjs'
import { SKIN_KEY, normalizeSkin } from '../settings/skin.mjs'
import { normalizeCfg } from '../voice/voice-prefs.mjs'
import { WEB_STORE_KEY } from './web-save-limit.mjs'

export function createNotifySync({ store, prefs }) {
  const start = { ...prefs.value }
  return {
    async catchUp() {
      const saved = await store.load()
      if (!saved?.notify) return
      const mine = prefs.value, before = lastSaved(store, 'notify', start), theirs = notifyFromSaved(saved)
      noteSaved(store, { notify: theirs })
      const next = Object.fromEntries(NOTIFY_KEYS.map(k => [k, mine[k] === before?.[k] ? theirs[k] : mine[k]]))
      if (NOTIFY_KEYS.some(k => next[k] !== mine[k])) prefs.value = next
    },
  }
}

export const onOtherTabPrefs = ({ notifySync, browserNotify, skin, voiceCfg, loadVoice, log = console.warn }) => async e => {
  if (e?.key === BROWSER_NOTIFY_KEY) browserNotify.reread()
  if (e?.key === SKIN_KEY) skin.value = normalizeSkin(e.newValue)
  if (e?.key !== WEB_STORE_KEY) return
  try {
    await notifySync.catchUp()
    Object.assign(voiceCfg, normalizeCfg(await loadVoice()))
  } catch (err) { log('[ASN]', `prefs saved by another tab unreadable, keeping this tab's: ${String(err?.message ?? err)}`) }
}
