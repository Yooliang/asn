import { CODE_UNREADABLE, hasCode } from './settings-save.mjs'

export const LOAD_TRIES = 11
export const LOAD_GAP_MS = 500
export const SETTINGS_UNREAD_TEXT = '個人設定暫時讀不到，這次先用預設值，改了也不會存。請關掉 ASN 再開一次，原本的設定還在。'

const heldStores = new WeakSet()
export const isHeldStore = store => heldStores.has(store)

export async function loadOrHold(store, { wait = ms => new Promise(r => setTimeout(r, ms)), warn = console.warn } = {}) {
  for (let n = 1; ; n++) {
    try { return await store.load() } catch (e) {
      if (!hasCode(e, CODE_UNREADABLE)) throw e
      if (n >= LOAD_TRIES) {
        const refuse = async () => { throw e }
        Object.assign(store, { patch: refuse, save: refuse })
        heldStores.add(store)
        warn('[ASN] 設定檔一直讀不到，這次用預設值，也不會寫回去')
        return null
      }
    }
    await wait(LOAD_GAP_MS)
  }
}
