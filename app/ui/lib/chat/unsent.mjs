import { isRoomChat, roomIdOf } from '../mobile/mobile-rooms.mjs'
import { messageText } from '../notice/notify.mjs'
import { plainChineseError } from '../notice/plain-errors.mjs'
import { PEND_ACTS, PEND_TEXT } from '../photo/pending-attach.mjs'
import { friendlySendError } from '../partner/display-only.mjs'

export const UNSENT_TEXT = Object.freeze({ busy: PEND_TEXT.busy, unknown: '現在送不出去，請稍後再試。', label: '沒有送到的訊息' })
const [RETRY, REMOVE] = PEND_ACTS
export const UNSENT_ACTS = Object.freeze([RETRY, Object.freeze({ key: 'edit', label: '修改' }), REMOVE])

export const createPostText = ({ hub, getCore }) => async (id, text, opts) => {
  if (isRoomChat(id)) return (await hub.post(roomIdOf(id), text, { replySeq: opts?.replySeq, sent: opts?.sent })) ? { ok: true } : { ok: false, error: hub.st.note }
  const r = await getCore().send(id, text, { ...opts, keep: true })
  if (r.ok) return r
  console.info('[ASN] send failed', r.error)
  return { ok: false, error: plainChineseError(friendlySendError(r.error), UNSENT_TEXT.unknown) }
}

export function createUnsent({ post, changed = () => {}, now = () => Date.now(), newId = () => globalThis.crypto?.randomUUID?.() }) {
  const kept = new Map()
  let last = 0
  const rows = (id, log = []) => (kept.get(id) ?? []).filter(e => !e.seq || !log.some(m => m.seq === e.seq)).map(({ n, text, why, busy, first, t }) => ({ k: 'unsent', id: `unsent-${n}`, n, text, why, busy, first, t }))
  const find = (id, n) => kept.get(id)?.find(e => e.n === n)
  const drop = (id, n) => kept.set(id, (kept.get(id) ?? []).filter(e => e.n !== n))
  async function attempt(id, e) {
    e.busy = true
    changed(id)
    const sent = seq => { if (Number.isInteger(seq)) e.seq = seq; else drop(id, e.n) }
    const r = await post(id, e.text, { ...e.opts, sent })
    const ok = r?.ok !== false
    e.busy = e.first = false
    if (ok) drop(id, e.n)
    else e.why = messageText('send_lost', { text: r.error })
    changed(id)
    return ok ? { ok } : { ok, why: e.why }
  }
  function send(id, text, given) {
    last += 1
    const e = { n: last, text, opts: { ...given, clientId: newId() }, why: '', first: true, t: now() }
    kept.set(id, [...(kept.get(id) ?? []), e])
    return attempt(id, e)
  }
  async function act(id, n, key) {
    const e = find(id, n)
    if (!e || e.busy) return
    if (key === 'retry') return void await attempt(id, e)
    if (key !== 'remove') return
    drop(id, n)
    changed(id)
  }
  return { rows, send, act, clear: id => { kept.delete(id) } }
}
