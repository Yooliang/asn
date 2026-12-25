import { isRoomChat, roomIdOf } from '../mobile/mobile-rooms.mjs'
import { messageText } from '../notice/notify.mjs'
import { plainChineseError } from '../notice/plain-errors.mjs'
import { PEND_ACTS, PEND_TEXT } from '../photo/pending-attach.mjs'
import { friendlySendError } from '../partner/display-only.mjs'

export const UNSENT_TEXT = Object.freeze({ busy: PEND_TEXT.busy, unknown: '現在送不出去，請稍後再試。', label: '沒有送到的訊息' })
const [RETRY, REMOVE] = PEND_ACTS
export const UNSENT_ACTS = Object.freeze([RETRY, Object.freeze({ key: 'edit', label: '修改' }), REMOVE])

export const createPostText = ({ hub, getCore }) => async (id, text, opts) => {
  if (isRoomChat(id)) return (await hub.post(roomIdOf(id), text, { replySeq: opts?.replySeq, clientId: opts?.clientId })) ? { ok: true } : { ok: false, error: hub.st.note }
  const r = await getCore().send(id, text, { ...opts, keep: true })
  if (r.ok) return r
  console.info('[ASN] send failed', r.error)
  return { ok: false, error: plainChineseError(friendlySendError(r.error), UNSENT_TEXT.unknown) }
}

export function createUnsent({ post, changed = () => {}, now = () => Date.now(), newId = () => globalThis.crypto?.randomUUID?.() }) {
  const kept = new Map()
  let last = 0
  const rows = id => (kept.get(id) ?? []).map(({ n, text, why, busy, t }) => ({ k: 'unsent', id: `unsent-${n}`, n, text, why, busy, t }))
  const find = (id, n) => kept.get(id)?.find(e => e.n === n)
  const drop = (id, n) => kept.set(id, (kept.get(id) ?? []).filter(e => e.n !== n))
  const attempt = async (id, text, opts) => {
    const r = await post(id, text, opts)
    return r?.ok === false ? { ok: false, why: messageText('send_lost', { text: r.error }) } : { ok: true }
  }
  async function send(id, text, given) {
    const opts = { ...given, clientId: newId() }
    const r = await attempt(id, text, opts)
    if (!r.ok) {
      last += 1
      kept.set(id, [...(kept.get(id) ?? []), { n: last, text, opts, why: r.why, busy: false, t: now() }])
    }
    changed(id)
    return r
  }
  async function retry(id, e) {
    if (e.busy) return
    e.busy = true
    changed(id)
    const r = await attempt(id, e.text, e.opts)
    e.busy = false
    if (r.ok) drop(id, e.n)
    else e.why = r.why
    changed(id)
  }
  async function act(id, n, key) {
    const e = find(id, n)
    if (!e) return
    if (key === 'retry') return retry(id, e)
    if (key !== 'remove' || e.busy) return
    drop(id, n)
    changed(id)
  }
  return { rows, send, act, clear: id => { kept.delete(id) } }
}
