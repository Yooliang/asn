import { NOTICE_CAT_ALL, NOTICE_CAT_LABEL, NOTICE_KIND_PREFIX, noticeCategory, noticeGoRows, rowKey } from './notice.mjs'
import { contextMessages } from './notice-context.mjs'

export const LOCAL_MSG = 'local'
const NEW_DEVICE_KIND = `${NOTICE_KIND_PREFIX}new_device`

export function createFirstSeen() {
  const seen = new Map()
  return {
    stamp(keys, now = Date.now()) {
      const live = new Set(keys)
      for (const k of [...seen.keys()]) if (!live.has(k)) seen.delete(k)
      for (const k of live) if (!seen.has(k)) seen.set(k, now)
      return k => seen.get(k) ?? now
    },
  }
}

export const filterNoticeFeed = (feed, cat = NOTICE_CAT_ALL) => (cat === NOTICE_CAT_ALL || !NOTICE_CAT_LABEL[cat] ? feed : feed.filter(m => m && m.k !== LOCAL_MSG && noticeCategory(m.kind) === cat))

const timeOf = (row, at) => (Number.isFinite(row.t) && row.t > 0 ? row.t : at(row.key))

const insertByTime = (out, item) => {
  const at = out.findIndex(m => m && m.k !== LOCAL_MSG && Number.isFinite(Number(m.t)) && Number(m.t) > item.t)
  if (at < 0) out.push(item)
  else out.splice(at, 0, item)
}

export function noticeFeed(log, { locals = [], context = [], firstSeen = null, now = Date.now(), goOpts = {} } = {}) {
  const list = Array.isArray(log) ? log : []
  const goOf = new Map(noticeGoRows(list, { ...goOpts, now, max: Infinity }).map(r => [r.key, r.go]))
  const gone = goOpts.newDevicePending
  const lastNew = new Map()
  list.forEach((m, i) => { if (m && m.k === 'them' && m.kind === NEW_DEVICE_KIND && typeof m.node === 'string') lastNew.set(m.node.trim(), i) })
  const back = []
  list.forEach((m, i) => {
    if (m && m.k === 'them' && m.kind === NEW_DEVICE_KIND && typeof m.node === 'string' && m.node.trim() && gone?.(m.node.trim(), Number(m.t) || 0) === false) return
    const latest = m?.kind !== NEW_DEVICE_KIND || typeof m.node !== 'string' || lastNew.get(m.node.trim()) === i
    const go = m && m.k === 'them' && latest ? goOf.get(rowKey(m, i)) : null
    back.push(go ? { ...m, go } : m)
  })
  const at = (firstSeen ?? createFirstSeen()).stamp(locals.map(r => r.key), now)
  const items = locals.map(row => ({ k: LOCAL_MSG, id: row.key, t: timeOf(row, at), text: row.title, row })).sort((a, b) => a.t - b.t)
  const out = back.slice()
  for (const item of items) insertByTime(out, item)
  for (const item of contextMessages(context, { chatState: goOpts.chatState })) insertByTime(out, item)
  return out
}
