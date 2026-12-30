import { mergePins } from '../chat/chat-pins.mjs'
import { loadOrHold } from '../settings/settings-load.mjs'
import { patchWithFallback } from '../settings/settings-save.mjs'
import { DEFAULT_SKIN, normalizeSkin } from '../settings/skin.mjs'

export async function loadMovedMe(store, { warn = console.warn, wait } = {}) {
  const saved = (await loadOrHold(store, { wait, warn })) ?? {}
  const { skin, chatPins, ...mobilePrefs } = saved.mobilePrefs ?? {}
  if (skin === undefined && chatPins === undefined) return saved
  const moved = {
    mobilePrefs,
    ...(skin !== undefined && normalizeSkin(saved.skin) === DEFAULT_SKIN ? { skin: normalizeSkin(skin) } : {}),
    ...(chatPins !== undefined ? { chatPins: mergePins(saved.chatPins, chatPins) } : {}),
  }
  const next = { ...saved, ...moved }
  const written = await patchWithFallback(store, moved, () => next).catch(e => { warn('舊手機頁的外觀與釘選沒寫回，下次開啟再搬', e); return false })
  return written ? next : { ...next, mobilePrefs: saved.mobilePrefs }
}
