export const DRAFTS_KEY = 'asnWebDrafts'
export const DRAFTS_MAX = 200_000

export function createWebDrafts({ storage, owner, log = console.warn }) {
  const clear = () => { try { storage?.removeItem(DRAFTS_KEY) } catch (e) { log('[ASN]', `打到一半的字清不掉：${String(e?.message ?? e)}`) } }
  return {
    clear,
    load() {
      const who = owner()
      if (!storage || !who) return {}
      try {
        const saved = JSON.parse(storage.getItem(DRAFTS_KEY) ?? 'null')
        if (!saved) return {}
        if (saved.owner !== who) { clear(); return {} }
        return Object.fromEntries(Object.entries(saved.texts ?? {}).filter(([key, text]) => key && typeof text === 'string' && text))
      } catch (e) {
        log('[ASN]', `打到一半的字讀不回來：${String(e?.message ?? e)}`)
        clear()
        return {}
      }
    },
    save(texts) {
      const who = owner()
      if (!storage || !who) return
      if (!Object.keys(texts).length) { clear(); return }
      const body = JSON.stringify({ owner: who, texts })
      if (body.length > DRAFTS_MAX) { log('[ASN]', `打到一半的字太多，這次不存（${body.length}）`); clear(); return }
      try { storage.setItem(DRAFTS_KEY, body) } catch (e) { log('[ASN]', `打到一半的字存不進分頁暫存：${String(e?.message ?? e)}`) }
    },
  }
}
