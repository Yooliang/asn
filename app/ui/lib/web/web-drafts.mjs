import { cleanDrafts } from '../chat/draft-store.mjs'

export const DRAFTS_KEY = 'asnWebDrafts'
export const DRAFTS_MAX = 200_000

export const createWebDrafts = ({ storage, owner, log }) => createTabKeep({ storage, owner, key: DRAFTS_KEY, what: 'drafts ', max: DRAFTS_MAX, clean: cleanDrafts, log })

function fitNewest(texts, room) {
  let left = room
  const kept = Object.entries(texts).reverse().filter(([key, text]) => {
    const cost = JSON.stringify(key).length + JSON.stringify(text).length + 2
    if (cost > left) return false
    left -= cost
    return true
  })
  return Object.fromEntries(kept.reverse())
}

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
      let body = JSON.stringify({ owner: who, texts })
      if (body.length > max) {
        const kept = fitNewest(texts, max + 1 - JSON.stringify({ owner: who, texts: {} }).length)
        log('[ASN]', `${what}太多，這次不存 ${Object.keys(texts).length - Object.keys(kept).length} 筆（${body.length}）`)
        if (!Object.keys(kept).length) { clear(); return }
        body = JSON.stringify({ owner: who, texts: kept })
      }
      try { storage.setItem(key, body) } catch (e) { log('[ASN]', `${what}存不進分頁暫存：${String(e?.message ?? e)}`) }
    },
  }
}
