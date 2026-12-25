import { newClientId } from '../../core/client-id.mjs'
import { attachmentFromFile } from '../../photo/photo-canvas.mjs'
import { pendFailText, pendKind, makePreviewUrl, releasePreviewUrl, SENT_HOLD_MS, SENT_POLL_MS } from '../../photo/pending-attach.mjs'

const { ref, computed, nextTick, onBeforeUnmount, watch } = Vue

let seq = 0
const PEND_KEEP_MAX = 30
const byApp = new WeakMap()

function storeForApp() {
  const app = Vue.getCurrentInstance()?.appContext.app
  let store = app && byApp.get(app)
  if (!store) {
    store = { list: ref([]), held: new Map(), panes: new Set(), waiters: new Set() }
    if (app) byApp.set(app, store)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => {
        for (const e of store.list.value) releasePreviewUrl(e.preview)
        store.held.clear()
        store.list.value = []
        wake(store)
      })
    }
  }
  return store
}

function wake(store) {
  for (const resolve of store.waiters) resolve()
  store.waiters.clear()
}

async function paneFor(store, owner) {
  for (;;) {
    if (!store.list.value.some(e => e.owner === owner)) return null
    for (const pane of store.panes) if (pane.fid() === owner) return pane
    await new Promise(resolve => store.waiters.add(resolve))
  }
}

export const mineAttachIds = log => {
  const ids = new Set()
  for (const m of log ?? []) {
    if (m?.k !== 'me') continue
    for (const p of m.photos ?? []) if (p?.id) ids.add(p.id)
  }
  return ids
}

export function usePanePending({ props, fid, attachAndWait, scrollDown, followTail, tell, untell, busy }) {
  const store = storeForApp()
  const { list, held } = store
  const pane = { props, fid, attachAndWait }
  store.panes.add(pane)
  wake(store)
  watch(() => fid(), () => wake(store))
  onBeforeUnmount(() => { store.panes.delete(pane); wake(store) })
  const here = computed(() => list.value.filter(e => e.owner === fid()))

  const patch = (id, changes) => {
    list.value = list.value.map(e => (e.id === id ? { ...e, ...changes } : e))
    void nextTick(() => followTail())
  }

  function add(source, photo) {
    const id = `pend-${++seq}`
    const kind = pendKind(source ?? photo)
    held.set(id, { source, photo: photo && { ...photo, client_id: newClientId() } })
    const entry = {
      id, owner: fid(), kind, name: String(source?.name || photo?.name || ''), bytes: Number(source?.size) || 0,
      width: Number(photo?.width) || 0, height: Number(photo?.height) || 0,
      preview: makePreviewUrl(source, kind), noPrev: false, state: 'wait', error: '',
    }
    list.value = [...list.value, entry]
    while (list.value.length > PEND_KEEP_MAX) {
      const old = list.value.find(e => e.state === 'fail' && e.id !== id)
      if (!old) break
      console.info('[ASN] 暫存附件保留已滿，移掉最舊的失敗那則並釋放預覽網址：', old.name)
      drop(old.id)
    }
    void nextTick(() => scrollDown())
    return id
  }

  function drop(id) {
    const e = list.value.find(x => x.id === id)
    if (e) releasePreviewUrl(e.preview)
    held.delete(id)
    list.value = list.value.filter(x => x.id !== id)
    wake(store)
  }

  const hasNewMine = (seen, owner, target) => {
    const logs = [target.props.log, ...[...store.panes].filter(pane => pane.fid() === owner).map(pane => pane.props.log)]
    for (const log of logs) for (const id of mineAttachIds(log)) if (!seen.has(id)) return true
    return false
  }

  async function waitFormal(seen, owner, target) {
    const until = Date.now() + SENT_HOLD_MS
    await nextTick()
    while (!hasNewMine(seen, owner, target)) {
      if (Date.now() >= until) {
        console.info('[ASN] 正式那則沒有在時限內出現在記錄裡，先移掉暫存那則')
        return
      }
      await new Promise(resolve => setTimeout(resolve, SENT_POLL_MS))
    }
  }

  async function deliver(id, caption = '') {
    const h = held.get(id)
    if (!h) return { ok: false, error: '這個附件已經不在了' }
    const entry = list.value.find(x => x.id === id)
    const target = entry ? await paneFor(store, entry.owner) : null
    if (!target || held.get(id) !== h) return { ok: false, error: '這個附件已經不在了' }
    const seen = mineAttachIds(target.props.log)
    patch(id, { state: 'busy', error: '' })
    let res
    try {
      if (!h.photo) {
        h.photo = { ...await attachmentFromFile(h.source), client_id: newClientId() }
        patch(id, { width: Number(h.photo.width) || 0, height: Number(h.photo.height) || 0 })
      }
      res = await target.attachAndWait(h.photo, caption)
    } catch (e) {
      res = { ok: false, error: e?.message ?? e }
    }
    if (res?.ok === false) {
      const e = list.value.find(x => x.id === id)
      console.info('[ASN] 附件沒有傳出去，留在對話裡等重送或刪除：', e?.name ?? '', String(res.error ?? ''))
      patch(id, { state: 'fail', error: pendFailText(res.error) })
      return { ok: false, error: pendFailText(res.error), noted: res.noted === true }
    }
    await waitFormal(seen, entry.owner, target)
    drop(id)
    return res
  }

  async function retry(id) {
    const e = list.value.find(x => x.id === id)
    if (!e || e.state !== 'fail') return
    const owner = e.owner
    if (!busy.value) untell('photo_step', { friendId: owner })
    const r = await deliver(id, '')
    if (r.ok === false && !busy.value) tell('photo_failed', { text: r.error }, { friendId: owner, ...(r.noted ? { record: false } : {}) })
  }

  function onAct(id, key) {
    if (key === 'retry') void retry(id)
    else if (key === 'remove') drop(id)
  }

  const onNoPrev = id => patch(id, { noPrev: true })
  const onSize = (id, size) => {
    const e = list.value.find(x => x.id === id)
    if (e && !(e.width > 0) && size.width > 0 && size.height > 0) patch(id, size)
  }

  return { pendingHere: here, pendAdd: add, pendDeliver: deliver, pendDrop: drop, onPendAct: onAct, onPendNoPrev: onNoPrev, onPendSize: onSize }
}
