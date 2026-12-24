import { TEXT as KNOWN_TEXT, errorText, needsConfirm, peerOf } from '../mobile/mobile-known-peers.mjs'
import { unnamedLabelOf } from './device-known.mjs'

const PEER_NOTES = {
  get wrong() { return KNOWN_TEXT.wrong },
  get none() { return KNOWN_TEXT.noneMatch },
  get locked() { return KNOWN_TEXT.lockedNow },
  get blocked() { return KNOWN_TEXT.blocked },
  get expired() { return KNOWN_TEXT.expired },
  get not_ready() { return KNOWN_TEXT.notReady },
}

export function createPeerVerify({ api, reactive = x => x, log = () => {} }) {
  const kp = reactive({ list: [], loaded: false, listError: '' })
  const vp = reactive({ cur: null, sheet: false, busy: false, error: '', ch: null, note: '', sheetName: '', noteOwn: false })
  let vpPrev = null

  const loadKnown = async () => {
    try { kp.list = await api.list(); kp.loaded = true; kp.listError = '' } catch (e) { log('[ASN] 認得的電腦讀不到', String(e?.message ?? e)); kp.listError = errorText(e) }
  }
  const knownOf = node => (node ? kp.list.find(p => p.node === node) ?? null : null)
  const settle = () => { if (!vp.sheet && !vp.busy && vpPrev) { vp.cur = vpPrev.cur; vpPrev = null } }
  const settled = fn => async (...a) => { try { return await fn(...a) } finally { settle() } }
  const vpReset = () => { vpPrev = null; Object.assign(vp, { noteOwn: false, cur: null, sheet: false, busy: false, error: '', ch: null, note: '', sheetName: '' }) }
  const markConfirmed = cur => { if (vp.cur === cur) vp.cur = { ...cur, confirmed: true }; if (vpPrev?.cur?.node === cur.node) vpPrev = { cur: { ...vpPrev.cur, confirmed: true } } }

  const askPeer = async () => {
    const cur = vp.cur
    if (!cur || vp.busy) return
    vp.busy = true; vp.error = ''; vp.note = ''
    try {
      const ch = await api.challenge(cur)
      if (!ch) vp.note = KNOWN_TEXT.notReady
      else if (ch.state === 'locked') vp.note = KNOWN_TEXT.locked(ch.minutes)
      else if (ch.state === 'blocked') vp.note = KNOWN_TEXT.blocked
      else { vp.ch = ch; vp.sheetName = ch.localName === null ? cur.name : (ch.localName || unnamedLabelOf(cur.node)); vp.sheet = true }
    } catch (e) { log('[ASN] 出指紋題目沒成功', String(e?.message ?? e)); vp.note = errorText(e) } finally { vp.busy = false }
  }
  const openSheet = async () => {
    if (!vp.cur || vp.busy) return
    vp.noteOwn = false
    await askPeer()
  }
  const confirmKnown = async p => {
    if (!p?.node || p.confirmed || vp.busy) return
    const prev = vpPrev ?? { cur: vp.cur }
    vpReset(); vpPrev = prev
    vp.cur = peerOf({ node: p.node, confirmed: false }, p.label)
    vp.noteOwn = true
    await askPeer()
  }
  const closePeerSheet = () => { vp.sheet = false; vp.ch = null; vp.sheetName = '' }
  const choosePeer = async index => {
    const cur = vp.cur, ch = vp.ch
    if (!cur || !ch || vp.busy) return
    vp.busy = true; vp.error = ''
    try {
      const r = await api.pick(ch.id, index, cur.node)
      closePeerSheet()
      if (r === 'done') { markConfirmed(cur); vp.note = ''; void loadKnown() }
      else vp.note = PEER_NOTES[r] ?? ''
    } catch (e) { log('[ASN] 確認指紋沒成功', String(e?.message ?? e)); closePeerSheet(); vp.note = errorText(e) } finally { vp.busy = false }
  }

  return {
    kp, vp, loadKnown, knownOf,
    texts: KNOWN_TEXT, get body() { return KNOWN_TEXT.sheetBody },
    strip: () => needsConfirm(vp.cur),
    title: () => (vp.cur ? KNOWN_TEXT.sheetTitle(vp.sheetName || vp.cur.name) : ''),
    ownNote: () => (vp.noteOwn ? vp.note : ''),
    chatNote: () => (vp.note && !vp.noteOwn ? vp.note : ''),
    onRemoteStarted: r => { vpReset(); vp.cur = peerOf(r, r?.machine) },
    onRemoteEnded: () => vpReset(),
    clearOwnNote: () => { if (vp.noteOwn) { vp.note = ''; vp.noteOwn = false } },
    confirmKnown: settled(confirmKnown),
    openSheet: settled(openSheet),
    closePeerSheet: () => { closePeerSheet(); settle() },
    choosePeer: settled(choosePeer),
  }
}
