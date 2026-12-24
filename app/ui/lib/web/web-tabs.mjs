export const TABS_CHANNEL = 'asn-web-tabs'
export const GIVEN_MAX = 1000

const openChannel = () => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(TABS_CHANNEL) : null)
const mailRows = v => (Array.isArray(v) ? v.filter(m => typeof m?.id === 'string') : [])

export function createWebTabs({ channel = openChannel(), device, log = console.warn } = {}) {
  const given = new Set(), borrowed = new Set()
  let waiting = []
  let reading = false
  let onMail = () => {}
  let onLeave = () => {}
  const post = data => { try { channel?.postMessage({ ...data, device: device() }) } catch (e) { log('[ASN]', `通知其他分頁失敗：${String(e?.message ?? e)}`) } }
  const give = rows => {
    for (const m of rows) given.add(m.id)
    for (const id of given) { if (given.size <= GIVEN_MAX) break; given.delete(id); borrowed.delete(id) }
  }
  if (channel) channel.onmessage = ({ data }) => {
    if (data?.device !== device()) return
    if (data.leaving === true) { onLeave(); return }
    const known = new Set(waiting.map(m => m.id))
    const fresh = mailRows(data.mail).filter(m => !given.has(m.id) && !known.has(m.id))
    if (!fresh.length) return
    waiting.push(...fresh)
    if (!reading) onMail()
  }
  return {
    onMail(fn) { onMail = fn },
    onLeave(fn) { onLeave = fn },
    leaving() { post({ leaving: true }) },
    async inbox(read) {
      reading = true
      try {
        const out = await read()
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
