import { quoteKey } from './draft-store.mjs'

const textOf = v => (typeof v === 'string' ? v : '')

const both = (drafts, key) => ({ text: drafts.read(key), quote: drafts.read(quoteKey(key)) })

export const keepWindowDrafts = ({ hub, emit, drafts }) => hub.on('asn:cmd', c => {
  const key = textOf(c?.key)
  if (!key) return
  if (c.op === 'draft') { drafts.write(quoteKey(key), textOf(c.quote)); drafts.write(key, textOf(c.text)) }
  else if (c.op === 'draft-hello') void emit('asn:draft', { key, ...both(drafts, key) })
})

export function followWindowDraft({ hub, emit, drafts, key, watch, warn = console.warn }) {
  const tell = k => void emit('asn:cmd', { op: 'draft', key: k, ...both(drafts, k) })
  let asking = ''
  hub.subscribe('asn:draft', p => {
    if (!asking || p?.key !== asking) return
    asking = ''
    if (!textOf(p.text) || drafts.read(p.key)) return
    drafts.write(quoteKey(p.key), textOf(p.quote))
    drafts.write(p.key, textOf(p.text))
  })
  watch(key, async k => {
    asking = ''
    if (!k) return
    if (drafts.read(k)) { tell(k); return }
    asking = k
    try { await hub.readyFor(['asn:draft']) } catch (e) { warn(`[ASN] 事件 asn:draft 沒掛好，照送：${e?.message ?? e}`) }
    if (asking === k) void emit('asn:cmd', { op: 'draft-hello', key: k })
  }, { immediate: true })
  watch(() => (key() ? Object.values(both(drafts, key())).join('') : ''), () => { if (key()) tell(key()) })
}
