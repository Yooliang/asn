import { isRoomChat, roomIdOf } from '../mobile/mobile-rooms.mjs'
import { messageText } from '../notice/notify.mjs'
import { plainChineseError } from '../notice/plain-errors.mjs'
import { PEND_ACTS, PEND_TEXT } from '../photo/pending-attach.mjs'
import { friendlySendError } from '../partner/display-only.mjs'

export const UNSENT_TEXT = Object.freeze({ busy: PEND_TEXT.busy, unknown: '現在送不出去，請稍後再試。', label: '沒有送到的訊息', cut: '還在送的時候 ASN 就關掉了，不確定對方有沒有收到。' })
const [RETRY, REMOVE] = PEND_ACTS
export const UNSENT_ACTS = Object.freeze([RETRY, Object.freeze({ key: 'edit', label: '修改' }), REMOVE])

const KEEP_ROWS = 50
const KEEP_CHARS = 200_000
const keptOpts = ({ voice, replySeq, clientId } = {}) => ({ ...(voice === true ? { voice } : {}), ...(Number.isInteger(replySeq) ? { replySeq } : {}), ...(typeof clientId === 'string' && clientId ? { clientId } : {}) })

export const createPostText = ({ hub, getCore }) => async (id, text, opts) => {
  if (isRoomChat(id)) return (await hub.post(roomIdOf(id), text, { replySeq: opts?.replySeq, clientId: opts?.clientId, sent: opts?.sent })) ? { ok: true } : { ok: false, error: hub.st.note }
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
  function saved() {
    let left = KEEP_CHARS
    const all = [...kept].flatMap(([id, l]) => l.filter(e => !e.seq).map(({ text, opts, why, busy, t }) => ({ id, text, opts: keptOpts(opts), why: busy ? '' : why, t })))
    const unsent = all.sort((a, b) => b.t - a.t).slice(0, KEEP_ROWS).filter(e => (left -= e.text.length) >= 0).reverse()
    return unsent.length ? { unsent } : {}
  }
  function restore(list) {
    const good = (Array.isArray(list) ? list : []).filter(e => e && typeof e.id === 'string' && e.id && typeof e.text === 'string' && e.text)
    const back = new Map()
    for (const { id, text, opts, why, t } of good) {
      last += 1
      const e = { n: last, text, opts: { clientId: newId(), ...keptOpts(opts ?? {}) }, why: typeof why === 'string' && why ? why : UNSENT_TEXT.cut, busy: false, first: false, t: Number.isFinite(t) ? t : now() }
      back.set(id, [...(back.get(id) ?? []), e])
    }
    for (const [id, l] of back) { kept.set(id, [...l, ...(kept.get(id) ?? [])]); changed(id) }
  }
  return { rows, send, act, saved, restore, clear: id => { kept.delete(id) } }
}
