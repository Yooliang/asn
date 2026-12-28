import { latestCall } from '../core/latest-call.mjs'
import { safeLabel } from '../rooms/groups.mjs'
import { normalizeSearchQuery } from './search.mjs'
import { t } from '../i18n/t.mjs'

export const FIND_WAIT_MS = 300
const NOTHING_TO_SEARCH = ['no_ledger', 'not_member', 'not_signed_in']

export const newFindState = () => ({ on: false, wanted: '', phase: '', hits: [], more: false, unread: 0, note: '' })

export function createMessageFind({ api, st, later = (fn, ms) => setTimeout(fn, ms), drop = id => clearTimeout(id) }) {
  let timer = null
  const wipe = phase => Object.assign(st, { phase, hits: [], more: false, unread: 0, note: '' })
  const ask = latestCall({
    fetch: async () => {
      const q = st.wanted
      return api.search(q).then(r => ({ q, r }), e => ({ q, r: { error: String(e?.message ?? e) } }))
    },
    apply: ({ q, r }) => {
      const gone = NOTHING_TO_SEARCH.includes(r?.error)
      if (gone) st.on = false
      if (gone || q !== st.wanted || !q) { if (gone) wipe(''); return }
      wipe(r?.ok === true ? 'done' : 'fail')
      if (r?.ok === true) Object.assign(st, { hits: r.hits, more: r.more === true, unread: r.unread ?? 0 })
      else console.warn('[ASN] message search failed:', r?.error)
    },
    fail: e => console.warn('[ASN] message search results not shown:', e?.message ?? e),
  })
  const run = () => { wipe('busy'); return ask() }

  async function look() {
    if (st.on || !api) return
    let r = null
    try { r = await api.search('') } catch (e) { console.warn('[ASN] cannot tell if messages are searchable here:', e?.message ?? e) }
    if (r?.ok !== true || st.on) return
    st.on = true
    if (st.wanted) void run()
  }

  function type(query) {
    const wanted = normalizeSearchQuery(query)
    if (wanted === st.wanted) return
    st.wanted = wanted
    drop(timer)
    wipe(wanted && st.on ? 'busy' : '')
    if (wanted && st.on) timer = later(() => void ask(), FIND_WAIT_MS)
  }

  return { look, type, retry: run }
}

export function hitChat(hit, { friends = [], rooms = [] } = {}) {
  if (hit.kind !== 'pair') {
    const room = rooms.find(r => r.id === hit.room)
    return room ? { id: room.chatId, name: room.name, room } : null
  }
  const friend = friends.find(f => f.partnerId && hit.peer?.id === `p:${f.partnerId}`)
  return friend ? { id: friend.id, name: friend.nick, friend } : null
}

export const hitSpeaker = (hit, chat) => (hit.mine === true ? t('search.me') : safeLabel(hit.from_display_label || hit.from_label || hit.from_name || chat?.name || ''))
export const hitSpot = hit => ({ seq: hit.seq, id: hit.legacy_id ?? '', at: hit.at_ms })
