import { TEXT as KNOWN_TEXT, errorText, needsConfirm, peerOf } from '../mobile/mobile-known-peers.mjs'
import { unnamedLabelOf } from './device-known.mjs'
import { FP_SHOW_POLL_MS, FP_SHOW_TEXT, createFpShowFlow, newFpShowState } from './fp-show.mjs'

const SCAN_NOTES = { mismatch: KNOWN_TEXT.scanMismatch, bad_qr: KNOWN_TEXT.scanBad, blocked: KNOWN_TEXT.blocked, locked: KNOWN_TEXT.lockedNow, not_ready: KNOWN_TEXT.notReady }
const PEER_NOTES = { wrong: KNOWN_TEXT.wrong, none: KNOWN_TEXT.noneMatch, locked: KNOWN_TEXT.lockedNow, blocked: KNOWN_TEXT.blocked, expired: KNOWN_TEXT.expired, not_ready: KNOWN_TEXT.notReady }

export function createPeerVerify({ api, fpShowApi, reactive = x => x, asnOf = () => undefined, refreshRoster = async () => {}, onPageHide = () => {}, log = () => {}, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const kp = reactive({ list: [], loaded: false, listError: '' })
  const vp = reactive({ cur: null, method: false, sheet: false, busy: false, error: '', ch: null, note: '', sheetName: '', noteOwn: false })
  const fs = reactive(newFpShowState())
  const fpShow = createFpShowFlow({ state: fs, api: fpShowApi, log })
  let vpPrev = null
  let fsTimer = 0

  const loadKnown = async () => {
    try { kp.list = await api.list(); kp.loaded = true; kp.listError = '' } catch (e) { log('[ASN] 認得的電腦讀不到', String(e?.message ?? e)); kp.listError = errorText(e) }
  }
  const knownOf = node => (node ? kp.list.find(p => p.node === node) ?? null : null)
  const fsStopTimer = () => { clearIntervalFn(fsTimer); fsTimer = 0 }
  const fpShowEnd = () => { fsStopTimer(); void fpShow.finish() }
  const settle = () => {
    if (fs.phase !== 'idle' && !(vp.method && vp.cur && vp.cur.node === fs.node)) fpShowEnd()
    if (!vp.method && !vp.sheet && !vp.busy && vpPrev) { vp.cur = vpPrev.cur; vpPrev = null }
  }
  const settled = fn => async (...a) => { try { return await fn(...a) } finally { settle() } }
  const vpReset = () => { vpPrev = null; Object.assign(vp, { noteOwn: false, cur: null, method: false, sheet: false, busy: false, error: '', ch: null, note: '', sheetName: '' }); settle() }
  const markConfirmed = cur => { if (vp.cur === cur) vp.cur = { ...cur, confirmed: true }; if (vpPrev?.cur?.node === cur.node) vpPrev = { cur: { ...vpPrev.cur, confirmed: true } } }

  const openPeerSheet = async () => {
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
  const openMethodSheet = () => { if (!vp.cur || vp.busy) return; vp.noteOwn = false; vp.note = ''; vp.error = ''; vp.method = true }
  const closeMethodSheet = () => { vp.method = false; settle() }
  const confirmKnown = p => {
    if (!p?.node || p.confirmed || vp.busy) return
    const prev = vpPrev ?? { cur: vp.cur }
    vpReset(); vpPrev = prev
    vp.cur = peerOf({ node: p.node, confirmed: false }, p.label)
    openMethodSheet(); vp.noteOwn = true
  }
  const methodPickInstead = async () => { vp.method = false; await openPeerSheet() }
  const scanPeer = async () => {
    const cur = vp.cur
    if (!cur || vp.busy) return
    vp.busy = true; vp.error = ''; vp.note = ''
    let r = 'cancel'
    try { r = await api.scan(cur.node) } catch (e) { log('[ASN] 掃 QR code 核對指紋沒成功', String(e?.message ?? e)); vp.method = false; vp.note = errorText(e) } finally { vp.busy = false }
    if (r === 'cancel') return
    vp.method = false
    if (r === 'done') { markConfirmed(cur); vp.note = ''; void loadKnown(); return }
    if (r === 'no_camera') {
      await openPeerSheet()
      if (vp.sheet) vp.error = KNOWN_TEXT.scanNoCamera
      else if (!vp.note) vp.note = KNOWN_TEXT.scanNoCamera
      return
    }
    vp.note = SCAN_NOTES[r] ?? ''
  }
  const fpShowStart = async () => {
    const cur = vp.cur
    if (!cur || vp.busy) return
    fsStopTimer()
    await fpShow.start(cur.node, asnOf(cur.node))
    if (fs.phase === 'wait') fsTimer = setIntervalFn(() => { void fpShow.tick().then(() => { if (fs.phase !== 'wait') fsStopTimer() }) }, FP_SHOW_POLL_MS)
  }
  const fpShowRetry = async () => {
    try { await refreshRoster() } catch (e) { log('[ASN] 重讀名單失敗，照舊重試', String(e?.message ?? e)) }
    await fpShowStart()
  }
  const fpShowScan = async () => { await scanPeer(); fpShowEnd() }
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
  onPageHide(() => { if (fs.phase !== 'idle') fpShowEnd() })

  return {
    kp, vp, fs, loadKnown, knownOf,
    texts: KNOWN_TEXT, showTexts: FP_SHOW_TEXT, body: KNOWN_TEXT.sheetBody,
    strip: () => needsConfirm(vp.cur),
    title: () => (vp.cur ? KNOWN_TEXT.sheetTitle(vp.sheetName || vp.cur.name) : ''),
    ownNote: () => (vp.noteOwn ? vp.note : ''),
    chatNote: () => (vp.note && !vp.noteOwn ? vp.note : ''),
    onRemoteStarted: r => { vpReset(); vp.cur = peerOf(r, r?.machine) },
    onRemoteEnded: () => vpReset(),
    clearOwnNote: () => { if (vp.noteOwn) { vp.note = ''; vp.noteOwn = false } },
    confirmKnown: settled(confirmKnown),
    openMethodSheet: settled(openMethodSheet),
    closeMethodSheet,
    methodPickInstead: settled(methodPickInstead),
    scanPeer: settled(scanPeer),
    fpShowStart: settled(fpShowStart),
    fpShowRetry: settled(fpShowRetry),
    fpShowEnd: () => { fpShowEnd(); settle() },
    fpShowScan: settled(fpShowScan),
    closePeerSheet: () => { closePeerSheet(); settle() },
    choosePeer: settled(choosePeer),
  }
}
