import { isRoomChat, roomIdOf } from '../mobile/mobile-rooms.mjs'
import { messageText } from '../notice/notify.mjs'
import { plainChineseError } from '../notice/plain-errors.mjs'
import { PEND_ACTS, PEND_TEXT } from '../photo/pending-attach.mjs'
import { friendlySendError } from '../partner/display-only.mjs'

export const UNSENT_TEXT = Object.freeze({ busy: PEND_TEXT.busy, unknown: '現在送不出去，請稍後再試。', label: '沒有送到的訊息', cut: '還在送的時候 ASN 就關掉了，不確定對方有沒有收到。' })
const [RETRY, REMOVE] = PEND_ACTS
export const UNSENT_ACTS = Object.freeze([RETRY, Object.freeze({ key: 'edit', label: '修改' }), REMOVE])

export const CLOCK_OFF_MS = 600_000
const KEEP_ROWS = 50
const KEEP_CHARS = 200_000
const keptOpts = ({ voice, replySeq, clientId } = {}) => ({ ...(voice === true ? { voice } : {}), ...(Number.isInteger(replySeq) ? { replySeq } : {}), ...(typeof clientId === 'string' && clientId ? { clientId } : {}) })

const textOf = v => (typeof v === 'string' && v ? v : undefined)
const markOf = e => textOf(e?.mark) ?? textOf(e?.opts?.clientId)
const marksIn = list => (Array.isArray(list) ? list : []).filter(textOf)
const GONE_MAX = 200
function fitUnsent(all) {
  let left = KEEP_CHARS
  return [...all].sort((a, b) => b.t - a.t).slice(0, KEEP_ROWS).filter(e => (left -= e.text.length) >= 0).reverse()
}
const savedUnsent = (list, gone) => ({ ...(list.length && { unsent: list }), ...(gone.length && { unsentGone: gone.slice(-GONE_MAX) }) })
const wholeRows = list => (Array.isArray(list) ? list : []).filter(e => e && textOf(e.id) && textOf(e.text))
export function mergeUnsent(before, now) {
  const { unsent, unsentGone, ...rest } = now
  const gone = [...new Set([...marksIn(before?.unsentGone), ...marksIn(unsentGone)])]
  const mine = wholeRows(unsent), here = new Set(mine.map(markOf))
  const others = wholeRows(before?.unsent).filter(e => markOf(e) && !here.has(markOf(e)))
  return { ...rest, ...savedUnsent(fitUnsent([...others, ...mine].filter(e => !gone.includes(markOf(e)))), gone) }
}

export const createPostText = ({ hub, getCore }) => async (id, text, opts) => {
  if (isRoomChat(id)) {
    opts?.after?.(hub.raw(roomIdOf(id))?.last_seq)
    return (await hub.post(roomIdOf(id), text, { replySeq: opts?.replySeq, clientId: opts?.clientId, sent: opts?.sent })) ? { ok: true } : { ok: false, error: hub.st.note }
  }
  opts?.known?.(getCore().logOf(id))
  const r = await getCore().send(id, text, { ...opts, keep: true })
  if (r.ok) return r
  console.info('[ASN] send failed', r.error)
  return { ok: false, error: plainChineseError(friendlySendError(r.error), UNSENT_TEXT.unknown) }
}

export function createUnsent({ post, changed = () => {}, now = () => Date.now(), newId = () => globalThis.crypto?.randomUUID?.() }) {
  const kept = new Map(), confirmed = new Map(), gone = new Set()
  let last = 0
  const confirmedOf = id => confirmed.get(id) ?? confirmed.set(id, new Map()).get(id)
  const keyOf = m => m.seq ?? m.id
  const lately = (e, m) => m.k === 'me' && m.text === e.text && m.seq === undefined && textOf(m.id) && !m.from && !m.photos && m.t > e.t - CLOCK_OFF_MS
  const isIt = (e, m) => Number.isInteger(e.after) ? m.k === 'me' && m.seq > e.after && m.text === e.text : e.known?.includes(m.id) === false && lately(e, m)
  function noteArrived(id, log) {
    const list = kept.get(id) ?? []
    const taken = new Set([...confirmedOf(id).keys(), ...list.map(e => e.back)])
    for (const e of list) {
      if (e.back || e.seq) continue
      const it = log.find(m => isIt(e, m) && !taken.has(keyOf(m)))
      if (it) taken.add(e.back = keyOf(it))
    }
  }
  function rows(id, log = []) {
    noteArrived(id, log)
    return (kept.get(id) ?? []).filter(e => !e.back && !log.some(m => e.seq && m.seq === e.seq)).map(({ n, text, why, busy, first, t, opts }) => ({ k: 'unsent', id: `unsent-${n}`, n, text, why, busy, first, t, replySeq: opts.replySeq }))
  }
  const find = (id, n) => kept.get(id)?.find(e => e.n === n)
  const settled = e => { if (e.stored) gone.add(markOf(e)) }
  const drop = (id, n) => kept.set(id, (kept.get(id) ?? []).filter(e => e.n !== n || settled(e)))
  async function attempt(id, e) {
    e.busy = true
    changed(id)
    const sent = key => {
      if (key !== undefined) confirmedOf(id).set(key, e.text)
      if (Number.isInteger(key)) e.seq = key
      else drop(id, e.n)
      for (const other of kept.get(id)) if (other !== e && key !== undefined && other.back === key) { other.back = undefined; if (gone.has(markOf(other))) other.mark = newId() }
    }
    const after = seq => { if (Number.isInteger(seq)) e.after ??= seq }
    const known = log => { e.known ??= log.filter(m => lately(e, m)).map(m => m.id) }
    const r = await post(id, e.text, { ...e.opts, sent, after, known })
    const ok = r?.ok !== false || e.elsewhere === true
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
  const takenLike = (id, text) => [...[...confirmedOf(id)].filter(([, said]) => said === text).map(([key]) => key), ...kept.get(id).filter(e => e.text === text).flatMap(e => e.back ?? [])]
  function saved() {
    for (const e of [...kept.values()].flat()) if (e.seq || e.back) settled(e); else e.stored = true
    const all = [...kept].flatMap(([id, l]) => l.filter(e => !e.seq && !e.back).map(({ text, opts, mark, why, busy, t, after, known }) => ({ id, text, opts: keptOpts(opts), ...(mark && { mark }), why: busy ? '' : why, t, ...(after >= 0 && { after }), ...(known && { known }), ...((after >= 0 || known) && { confirmed: takenLike(id, text).filter(key => known || key > after) }) })))
    return savedUnsent(fitUnsent(all), [...gone])
  }
  function restore(list) {
    const good = wholeRows(list)
    const back = new Map()
    for (const { id, text, opts, mark, why, t, after, known, confirmed: taken } of good) {
      last += 1
      for (const key of Array.isArray(taken) ? taken : []) confirmedOf(id).set(key, text)
      const e = { n: last, text, opts: { clientId: newId(), ...keptOpts(opts ?? {}) }, mark: textOf(mark), stored: true, why: typeof why === 'string' && why ? why : UNSENT_TEXT.cut, busy: false, first: false, t: Number.isFinite(t) ? t : now(), after: Number.isInteger(after) ? after : undefined, known: Array.isArray(known) ? marksIn(known) : undefined }
      back.set(id, [...(back.get(id) ?? []), e])
    }
    for (const [id, l] of back) { kept.set(id, [...l, ...(kept.get(id) ?? [])]); changed(id) }
  }
  function settle(list) {
    const done = new Set(marksIn(list))
    for (const [id, l] of kept) {
      for (const e of l) if (e.busy && done.has(markOf(e))) e.elsewhere = true
      const left = l.filter(e => e.busy || !done.has(markOf(e)))
      if (left.length === l.length) continue
      kept.set(id, left)
      changed(id)
    }
  }
  return { rows, send, act, saved, restore, settle, waiting: () => [...kept.values()].some(l => l.length > 0), clear: id => { for (const e of kept.get(id) ?? []) settled(e); kept.delete(id) } }
}
