import { newClientId } from '../../core/client-id.mjs'
import { composeReply, quoteLine, replyNow } from '../reply-quote.mjs'
import { attachmentFromFile } from '../../photo/photo-canvas.mjs'
import { pendFailText, pendKind, makePreviewUrl, releasePreviewUrl, SENT_HOLD_MS, SENT_POLL_MS } from '../../photo/pending-attach.mjs'

const { ref, computed, nextTick, onBeforeUnmount, watch } = Vue

let seq = 0

export const mineAttachIds = log => {
  const ids = new Set()
  for (const m of log ?? []) {
    if (m?.k !== 'me') continue
    for (const p of m.photos ?? []) if (p?.id) ids.add(p.id)
  }
  return ids
}

export function usePanePending({ props, fid, draftKey, drafts, replying, giveBack, attachAndWait, scrollDown, followTail, tell, untell, busy }) {
  const list = ref([])
  const held = new Map()
  const unsaid = []
  let gone = false
  watch(busy, on => { if (!on) unsaid.length = 0 })
  const sayLost = lost => { void attachAndWait(lost.item, '', lost.owner) }
  const here = computed(() => list.value.filter(e => e.owner === fid()))

  const patch = (id, changes) => {
    list.value = list.value.map(e => (e.id === id ? { ...e, ...changes } : e))
    if (!gone) void nextTick(() => followTail())
  }

  function add(source, photo) {
    const id = `pend-${++seq}`
    const kind = pendKind(source ?? photo)
    held.set(id, { key: draftKey.value, source, photo: photo && { ...photo, client_id: newClientId() } })
    const entry = {
      id, owner: fid(), kind, name: String(source?.name || photo?.name || ''), bytes: Number(source?.size) || 0,
      width: Number(photo?.width) || 0, height: Number(photo?.height) || 0,
      preview: makePreviewUrl(source, kind), noPrev: false, state: 'wait', error: '',
    }
    list.value = [...list.value, entry]
    void nextTick(() => scrollDown())
    return id
  }

  function said(ids, caption, key, inBox) {
    const id = gone ? '' : ids.find(x => held.has(x))
    if (id) {
      Object.assign(held.get(id), { caption, inBox })
      patch(id, { caption: inBox ? '' : caption })
    } else if (!inBox) drafts.back(key, caption)
  }

  function takeSaid({ key, caption = '', inBox, reply }) {
    if (!inBox) return caption
    if (drafts.read(key).trim() !== caption) return ''
    drafts.write(key, '')
    const quoted = reply?.target
    if (quoted && drafts.quote(key) === quoted) drafts.setQuote(key, null)
    return caption
  }

  function giveBackSaid(e) {
    const { key, caption, inBox } = held.get(e.id) ?? {}
    if (e.state === 'fail' && caption && !inBox) drafts.back(key, caption)
  }

  function drop(id) {
    const e = list.value.find(x => x.id === id)
    if (e) releasePreviewUrl(e.preview)
    held.delete(id)
    list.value = list.value.filter(x => x.id !== id)
  }

  const hasNewMine = seen => { for (const id of mineAttachIds(props.log)) if (!seen.has(id)) return true; return false }

  async function waitFormal(seen) {
    const until = Date.now() + SENT_HOLD_MS
    await nextTick()
    while (!gone && !hasNewMine(seen)) {
      if (Date.now() >= until) {
        console.info('[ASN] 正式那則沒有在時限內出現在記錄裡，先移掉暫存那則')
        return
      }
      await new Promise(resolve => setTimeout(resolve, SENT_POLL_MS))
    }
  }

  async function deliver(id, caption = '', reply = null) {
    const h = held.get(id)
    if (!h) return { ok: false, error: '這個附件已經不在了' }
    const { owner, name } = list.value.find(x => x.id === id)
    const seen = mineAttachIds(props.log)
    patch(id, { state: 'busy', error: '' })
    if (reply) h.reply = reply
    const asked = h.reply?.sent ? null : replyNow(h.reply?.target, owner === fid() ? props.friend : null)
    const quote = { reply_to: asked?.seq }
    if (h.photo) Object.assign(h.photo, quote)
    if (asked) caption = composeReply(asked, caption.trim() || (asked.mention && `@${asked.mention}`)) || quoteLine(asked.author, asked.excerpt)
    let res
    try {
      if (!h.photo) {
        h.photo = { ...await attachmentFromFile(h.source), client_id: newClientId(), ...quote }
        patch(id, { width: Number(h.photo.width) || 0, height: Number(h.photo.height) || 0 })
      }
      res = await attachAndWait(h.photo, caption, owner, list.value.filter(x => x.owner === owner && x.state === 'wait').map(x => x.name))
    } catch (e) {
      res = { ok: false, error: e?.message ?? e }
      const lost = { owner, item: { name, lost: pendFailText(res.error) } }
      if (gone) sayLost(lost)
      else if (busy.value) unsaid.push(lost)
    }
    if (h.reply && res?.ok !== false) h.reply.sent = true
    if (res?.ok === false) {
      const e = list.value.find(x => x.id === id)
      console.info('[ASN] 附件沒有傳出去，留在對話裡等重送或刪除：', e?.name ?? '', String(res.error ?? ''))
      patch(id, { state: 'fail', error: pendFailText(res.error) })
      return { ok: false, error: pendFailText(res.error), noted: res.noted === true }
    }
    await waitFormal(seen)
    drop(id)
    return res
  }

  async function retry(id) {
    const e = list.value.find(x => x.id === id)
    if (!e || e.state !== 'fail') return
    const owner = e.owner
    if (!busy.value) untell('photo_step', { friendId: owner })
    const h = held.get(id), caption = takeSaid(h)
    Object.assign(h, { caption: '', inBox: false })
    patch(id, { caption })
    const r = await deliver(id, caption)
    if (r.ok === false) giveBack([id], caption, { key: h.key, owner, reply: h.reply })
    if (r.ok === false && !busy.value) tell('photo_failed', { text: r.error }, { friendId: owner, ...(r.noted ? { record: false } : {}) })
  }

  function onAct(id, key) {
    if (key === 'retry') void retry(id)
    else if (key === 'remove') { list.value.filter(e => e.id === id).forEach(giveBackSaid); drop(id) }
  }

  const onNoPrev = id => patch(id, { noPrev: true })
  const onSize = (id, size) => {
    const e = list.value.find(x => x.id === id)
    if (e && !(e.width > 0) && size.width > 0 && size.height > 0) patch(id, size)
  }

  onBeforeUnmount(() => {
    gone = true
    for (const e of list.value) releasePreviewUrl(e.preview)
    list.value.forEach(giveBackSaid)
    unsaid.forEach(sayLost)
  })

  return { pendingHere: here, pendAdd: add, pendDeliver: deliver, pendSaid: said, pendDrop: drop, onPendAct: onAct, onPendNoPrev: onNoPrev, onPendSize: onSize }
}
