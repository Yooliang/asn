import { getLocal, setLocal } from '../settings/local-prefs.mjs'

export const D_KEY = 'asnNoticeNotified'
export const D_KEEP_MS = 24 * 60 * 60 * 1000
export const D_MAX = 200

const clean = e => e && typeof e === 'object' && typeof e.dkey === 'string' && typeof e.text === 'string' && Number.isFinite(e.at)

export function pruneEntries(list, now) {
  const fresh = list.filter(e => now - e.at <= D_KEEP_MS).sort((a, b) => b.at - a.at)
  return fresh.slice(0, D_MAX)
}

export function readEntries(storage = undefined, now = Date.now()) {
  try {
    const raw = getLocal(D_KEY, storage)
    const v = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? pruneEntries(v.filter(clean), now) : []
  } catch (e) {
    console.info('[ASN] 通知分頁：本機記錄讀不出來，當沒有', String(e?.message ?? e))
    return []
  }
}

const defaultWatch = handler => {
  if (typeof globalThis.addEventListener !== 'function') return () => {}
  const on = ev => { if (ev?.key === D_KEY || ev?.key === null) handler() }
  globalThis.addEventListener('storage', on)
  return () => globalThis.removeEventListener('storage', on)
}

export function createNoticeDStore({ reactive = x => x, storage = undefined, now = () => Date.now(), watchStorage = defaultWatch, log = (...a) => console.info(...a) } = {}) {
  const st = reactive({ list: readEntries(storage, now()) })
  const reload = () => { st.list = readEntries(storage, now()) }
  const stop = watchStorage(reload)
  const save = () => {
    try { setLocal(D_KEY, JSON.stringify(st.list), storage) } catch (e) { log('[ASN] 通知分頁：存不進本機', String(e?.message ?? e)) }
  }
  const sink = {
    write(e) {
      if (!clean(e)) { log('[ASN] 通知分頁：這一則格式不對，不寫入'); return }
      reload()
      const prev = st.list.find(x => x.dkey === e.dkey)
      const entry = { dkey: e.dkey, key: e.key, text: e.text, level: e.level, priority: e.priority, friendId: e.friendId ?? '', at: e.at, count: (prev?.count ?? 0) + 1, ended: false }
      st.list = pruneEntries([...st.list.filter(x => x.dkey !== e.dkey), entry], now())
      save()
    },
    end(dkey) {
      reload()
      const hit = st.list.find(x => x.dkey === dkey)
      if (!hit || hit.ended) return
      st.list = st.list.map(x => (x.dkey === dkey ? { ...x, ended: true } : x))
      save()
    },
  }
  return { st, sink, save, reload, stop }
}
