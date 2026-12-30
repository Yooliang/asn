import { accountOfToken } from './web-session.mjs'
import { LOOK_KEEP_MS } from './web-looking.mjs'

export const TABS_CHANNEL = 'asn-web-tabs'
export const GIVEN_MAX = 1000

const openChannel = () => {
  if (typeof BroadcastChannel !== 'function') return null
  const channel = new BroadcastChannel(TABS_CHANNEL)
  channel.unref?.()
  return channel
}
const mailRows = v => (Array.isArray(v) ? v.filter(m => typeof m?.id === 'string') : [])

export function tabScope(session, log = console.warn) {
  try {
    const account = accountOfToken(session.token())
    return account ? `${session.deviceId()}/${account}` : ''
  } catch (e) { log('[ASN]', `登入憑證裡讀不到帳號，分頁之間先不互通：${String(e?.message ?? e)}`); return '' }
}

export function createWebTabs({ channel = openChannel(), scope, log = console.warn, clock = Date.now } = {}) {
  const given = new Set(), borrowed = new Set()
  const self = Math.random(), others = new Map()
  let looking = ''
  let waiting = []
  let reading = false
  let owner = ''
  let onMail = () => {}
  let onLeave = () => {}
  const mine = () => {
    const now = scope()
    if (now && now !== owner) { owner = now; waiting = []; given.clear(); borrowed.clear(); others.clear() }
    return now
  }
  const post = data => { const from = mine(); if (from) try { channel?.postMessage({ ...data, scope: from }) } catch (e) { log('[ASN]', `通知其他分頁失敗：${String(e?.message ?? e)}`) } }
  const give = rows => {
    for (const m of rows) given.add(m.id)
    for (const id of given) { if (given.size <= GIVEN_MAX) break; given.delete(id); borrowed.delete(id) }
  }
  if (channel) channel.onmessage = ({ data }) => {
    const here = mine()
    if (!here || data?.scope !== here) return
    if (data.leaving === true) { others.delete(data.tab); onLeave(); return }
    if (typeof data.looking === 'string') { others.set(data.tab, { id: data.looking, at: clock() }); return }
    const known = new Set(waiting.map(m => m.id))
    const fresh = mailRows(data.mail).filter(m => !given.has(m.id) && !known.has(m.id))
    if (!fresh.length) return
    waiting.push(...fresh)
    if (!reading) onMail()
  }
  return {
    onMail(fn) { onMail = fn },
    onLeave(fn) { onLeave = fn },
    leaving() { looking = ''; post({ leaving: true, tab: self }) },
    look(id) {
      if (!id && !looking) return
      looking = id
      post({ looking, tab: self })
    },
    lookedAt: id => [...others.values()].some(o => o.id === id && clock() - o.at < LOOK_KEEP_MS),
    async inbox(read) {
      reading = true
      const before = mine()
      try {
        const out = await read()
        const after = mine()
        if (!after || (before && after !== before)) return out
        const rows = mailRows(out?.messages)
        const lent = new Set(waiting.map(m => m.id))
        const fresh = rows.filter(m => !given.has(m.id))
        if (fresh.length) post({ mail: fresh })
        const have = new Set(rows.map(m => m.id))
        const messages = [...(out?.messages ?? []), ...waiting.filter(m => !have.has(m.id))]
        waiting = []
        for (const id of lent) borrowed.add(id)
        give([...rows, ...messages.filter(m => lent.has(m?.id))])
        return { ...out, messages: messages.map(m => (lent.has(m?.id) ? { ...m, shared: true } : m)) }
      } finally { reading = false }
    },
    async ack(ids, send) {
      const own = ids.filter(id => !borrowed.delete(id))
      return own.length ? send(own) : {}
    },
  }
}
