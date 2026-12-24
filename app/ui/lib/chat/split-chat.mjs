import { draftKeyOf } from './draft-store.mjs'

const DRAFT_WAIT_MS = 150
const ASK_WAIT_MS = 20_000

export function carryDraft({ drafts, friend, hub, emit, watch, wait = DRAFT_WAIT_MS }) {
  let timer = null
  const key = () => draftKeyOf(friend())
  const post = () => { clearTimeout(timer); timer = null; emit('asn:cmd', { op: 'draft', key: key(), text: drafts.read(key()) }) }
  hub.subscribe('asn:draft', p => { if (p?.key === key() && p.text && !drafts.read(p.key)) drafts.write(p.key, p.text) })
  watch(key, async k => {
    if (!k) return
    try { await hub.readyFor(['asn:draft']) } catch (e) { return console.warn(`[ASN] 拿不回打到一半的字：${e?.message ?? e}`) }
    if (key() === k) emit('asn:cmd', { op: 'draft-ask', key: k })
  }, { immediate: true })
  watch(() => key() && drafts.read(key()), text => {
    if (!text) return post()
    timer ??= setTimeout(post, wait)
  })
}

export const mineViewVia = ({ api, hub, emit, wait = ASK_WAIT_MS }) => api && {
  ...api,
  available: async node => {
    let off = () => {}, timer = null
    const answer = new Promise(resolve => {
      off = hub.subscribe('asn:mine-view', r => { if (r?.node === node) resolve(r.ok) })
      timer = setTimeout(() => resolve(null), wait)
    })
    try {
      await hub.readyFor(['asn:mine-view'])
      emit('asn:cmd', { op: 'mine-view', node })
      return await answer
    } finally { clearTimeout(timer); off() }
  },
}
