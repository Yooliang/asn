export const INBOX_CHANNEL = 'asn-web-inbox'
export const INBOX_KNOWN_MAX = 1000
const WAKE = { kind: 'mail' }

const hasId = m => typeof m?.id === 'string' && m.id !== ''

export function createInboxShare({ who, wake, makeChannel = name => new globalThis.BroadcastChannel(name), log = console.warn }) {
  let channel = null
  let news = false
  let owner = ''
  const known = new Set()
  const held = new Map()
  const learn = mails => {
    for (const m of mails) known.add(m.id)
    for (const id of known) { if (known.size <= INBOX_KNOWN_MAX) break; known.delete(id) }
  }
  const mine = () => {
    const me = who()
    if (me !== owner) { owner = me; news = false; held.clear(); known.clear() }
    return me
  }
  try { channel = makeChannel(INBOX_CHANNEL) } catch (e) { log('[ASN]', `瀏覽器沒有分頁互通，兩個分頁各收各的信：${String(e?.message ?? e)}`) }
  if (channel) channel.onmessage = ev => {
    const me = mine()
    if (!me || ev?.data?.who !== me || !Array.isArray(ev.data.mails)) return
    const mails = ev.data.mails.filter(m => hasId(m) && !known.has(m.id))
    if (!mails.length) return
    learn(mails)
    for (const m of mails) held.set(m.id, { ...m, echo: true })
    news = true
    wake(WAKE)
  }
  return {
    async inbox(pull) {
      mine()
      if (news) { news = false; return { messages: [...held.values()] } }
      const got = await pull()
      const mails = (Array.isArray(got?.messages) ? got.messages : []).filter(hasId)
      const fresh = mails.filter(m => !known.has(m.id))
      const me = mine()
      if (channel && me && fresh.length) channel.postMessage({ who: me, mails: fresh })
      learn(fresh)
      for (const m of mails) held.delete(m.id)
      return held.size ? { ...got, messages: [...(got?.messages ?? []), ...held.values()] } : got
    },
    async ack(ids, send) {
      if (!Array.isArray(ids)) return send(ids)
      const rest = ids.filter(id => !held.delete(id))
      return rest.length ? send(rest) : {}
    },
  }
}
