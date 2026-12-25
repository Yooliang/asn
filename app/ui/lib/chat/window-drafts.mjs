const textOf = v => (typeof v === 'string' ? v : '')

export const keepWindowDrafts = ({ hub, emit, drafts }) => hub.on('asn:cmd', c => {
  const key = textOf(c?.key)
  if (!key) return
  if (c.op === 'draft') drafts.write(key, textOf(c.text))
  else if (c.op === 'draft-hello') void emit('asn:draft', { key, text: drafts.read(key) })
})

export function followWindowDraft({ hub, emit, drafts, key, watch, warn = console.warn }) {
  const tell = k => void emit('asn:cmd', { op: 'draft', key: k, text: drafts.read(k) })
  let asking = ''
  hub.subscribe('asn:draft', p => {
    if (!asking || p?.key !== asking) return
    asking = ''
    if (!drafts.read(p.key)) drafts.write(p.key, textOf(p.text))
  })
  watch(key, async k => {
    asking = ''
    if (!k) return
    if (drafts.read(k)) { tell(k); return }
    asking = k
    try { await hub.readyFor(['asn:draft']) } catch (e) { warn(`[ASN] 事件 asn:draft 沒掛好，照送：${e?.message ?? e}`) }
    if (asking === k) void emit('asn:cmd', { op: 'draft-hello', key: k })
  }, { immediate: true })
  watch(() => (key() ? drafts.read(key()) : ''), () => { if (key()) tell(key()) })
}
