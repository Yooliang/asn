import { cleanDrafts } from '../chat/draft-store.mjs'

export const DRAFTS_KEY = 'asnWebDrafts'
export const DRAFTS_MAX = 200_000

export const createWebDrafts = ({ storage, owner, log }) => createTabKeep({ storage, owner, key: DRAFTS_KEY, what: 'drafts ', max: DRAFTS_MAX, clean: cleanDrafts, log })

export function createTabKeep({ storage, owner, key, what, max, clean, log = console.warn }) {
  const clear = () => { try { storage?.removeItem(key) } catch (e) { log('[ASN]', `${what}清不掉：${String(e?.message ?? e)}`) } }
  return {
    clear,
    load() {
      const who = owner()
      if (!storage || !who) return {}
      try {
        const saved = JSON.parse(storage.getItem(key) ?? 'null')
        if (!saved) return {}
        if (saved.owner !== who) { clear(); return {} }
        return clean(saved.texts)
      } catch (e) {
        log('[ASN]', `${what}讀不回來：${String(e?.message ?? e)}`)
        clear()
        return {}
      }
    },
    save(texts) {
      const who = owner()
      if (!storage || !who) return
      if (!Object.keys(texts).length) { clear(); return }
      const body = JSON.stringify({ owner: who, texts })
      if (body.length > max) { log('[ASN]', `${what}太多，這次不存（${body.length}）`); clear(); return }
      try { storage.setItem(key, body) } catch (e) { log('[ASN]', `${what}存不進分頁暫存：${String(e?.message ?? e)}`) }
    },
  }
}
