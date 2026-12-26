import { makeLink } from '../link/link-core.mjs'
import { getLocal, sessionStore, setLocal } from '../settings/local-prefs.mjs'
import { BELL_EVENT, socketOrigin } from './web-bell.mjs'
import { createWebPace, PACE_EVENT } from './web-pace.mjs'
import { createResume, createResumeGate, createResumeStore, newsOf, newsOfFrame } from './web-resume.mjs'
import { createTabSeat } from './web-tab.mjs'
import { incoming, LINK_TOKEN_ACTION, outgoing } from './web-uplink.mjs'

export const LINK_PROTOCOL = 'asn-link.v1'
export const LINK_CURSOR_KEY = 'asnLinkCursor'
export const LINK_HIDDEN_MS = 10 * 60_000
export const LINK_RENEW_MS = 25 * 60_000
export const LINK_RENEW_RETRY_MS = 60_000
export const LINK_OPEN_TIMEOUT_MS = 20_000
export const LINK_STEADY_MS = 60_000
export const LINK_MAX_FAILURES = 8
export const LINK_REST_MS = 5 * 60_000
export const LINK_LATE_MS = 5 * 60_000
export const LINK_SPREAD_MS = 10_000

const REFUSED = new Set([401, 403, 404])
export const linkUrl = base => `${socketOrigin(base)}/link`
export const seatName = node => `asn-link:${node}`

export function createCursorStore({ node, storage }) {
  const prefix = `${node}:`
  return {
    load() {
      const saved = getLocal(LINK_CURSOR_KEY, storage) ?? ''
      const seq = saved.startsWith(prefix) ? Number(saved.slice(prefix.length)) : 0
      return Number.isSafeInteger(seq) && seq > 0 ? seq : 0
    },
    save: seq => { setLocal(LINK_CURSOR_KEY, `${prefix}${seq}`, storage) },
  }
}

export function createLinkTransport({ url, fetchToken, makeSocket, setTimer, clearTimer, now, random, onSettled, log }) {
  let round = 0
  let again = false
  let socket = null
  let timer = null
  let openedAt = null
  const disarm = () => { if (timer !== null) clearTimer(timer); timer = null }
  const arm = (fn, ms) => { disarm(); timer = setTimer(() => { timer = null; fn() }, ms) }
  const drop = () => {
    round += 1
    disarm()
    openedAt = null
    const s = socket
    socket = null
    if (!s) return
    s.onopen = null
    s.onmessage = null
    s.onclose = null
    try { s.close() } catch (e) { log('[ASN]', `關常駐連線失敗：${String(e?.message ?? e)}`) }
  }
  const end = (code, refused = false) => {
    const steady = openedAt !== null && now() - openedAt >= LINK_STEADY_MS
    drop()
    transport.onclose(code)
    onSettled({ steady, refused })
  }
  const renew = async () => {
    const mine = round
    let token = ''
    try { token = await fetchToken() } catch (e) { log('[ASN]', `常駐連線續期取不到憑證：${String(e?.message ?? e)}`) }
    if (mine !== round) return
    if (token) transport.send({ t: 'renew', token })
    else arm(renew, LINK_RENEW_RETRY_MS)
  }
  const receive = data => {
    let frame
    try { frame = JSON.parse(String(data)) } catch (e) { log('[ASN]', `常駐連線收到看不懂的訊息：${e?.name ?? 'Error'}`); return }
    if (frame?.t === 'renewed') { arm(renew, LINK_RENEW_MS); return }
    transport.onmessage(incoming(frame))
  }
  const transport = {
    onopen: () => {},
    onclose: () => {},
    onmessage: () => {},
    async open() {
      drop()
      const mine = round
      if (again) await new Promise(res => arm(res, random() * LINK_SPREAD_MS))
      if (mine !== round) return
      again = true
      let token
      try { token = await fetchToken() } catch (e) {
        if (mine !== round) return
        log('[ASN]', `常駐連線取不到憑證：${String(e?.message ?? e)}`)
        end(undefined, REFUSED.has(e?.status) || typeof e?.code === 'string')
        return
      }
      if (mine !== round) return
      try { socket = makeSocket(url, [LINK_PROTOCOL, token]) } catch (e) { log('[ASN]', `常駐連線開不起來：${e?.name ?? 'Error'}`); end(); return }
      arm(() => end(), LINK_OPEN_TIMEOUT_MS)
      socket.onopen = () => { openedAt = now(); arm(renew, LINK_RENEW_MS); transport.onopen() }
      socket.onmessage = ev => receive(ev.data)
      socket.onclose = ev => end(ev?.code)
    },
    send(frame) {
      if (socket && openedAt !== null) socket.send(JSON.stringify(outgoing(frame)))
    },
    close: drop,
  }
  return transport
}

export function createWebLink({
  backend, base, emit, screen,
  locks = globalThis.navigator?.locks,
  makeChannel = typeof globalThis.BroadcastChannel === 'function' ? name => new globalThis.BroadcastChannel(name) : null,
  makeSocket = (url, protocols) => new globalThis.WebSocket(url, protocols),
  storage = sessionStore(),
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), now = () => Date.now(), random = Math.random, onState = () => {}, log = console.warn,
}) {
  let node = ''
  let seat = null
  let link = null
  let gate = null
  let kept = null
  let rest = null
  let hide = null
  let unwatch = null
  let failures = 0
  let late = null
  let shown = 'off'
  let pressedAt = null
  let uplinkOn = false
  let quietUntil = 0

  const settle = state => {
    if (late !== null) clearTimer(late)
    late = null
    shown = state
    onState(state)
  }
  const waiting = () => {
    if (shown === 'replaced') settle('off')
    if (shown === 'down' || late !== null) return
    late = setTimer(() => { log('[ASN]', '常駐連線超過五分鐘沒接上，先靠門鈴與定時拉信，背景繼續重連'); settle('down') }, LINK_LATE_MS)
  }
  const replaced = () => {
    const again = pressedAt !== null && now() - pressedAt < LINK_STEADY_MS
    pressedAt = null
    gate?.reset()
    log('[ASN]', again ? '剛重新連線，常駐連線又換到別處，過一陣子再自己連' : '常駐連線換到別處，先只用門鈴，過一陣子再自己連')
    settle(again ? 'off' : 'replaced')
  }
  const pace = createWebPace({ steadyMs: LINK_STEADY_MS, now, show: p => { void emit(PACE_EVENT, p) }, tell: p => seat?.tell({ pace: p }) })
  const ring = news => { void emit(BELL_EVENT, news) }
  const take = news => { ring(news); if (news.rooms) kept?.advance(news.rooms) }
  const announce = news => { take(news); seat?.tell(news) }
  const fetchToken = async () => {
    const token = (await backend.call(LINK_TOKEN_ACTION, { body: {} }))?.token
    if (typeof token !== 'string' || !token) throw new Error('後台沒給連線憑證')
    return token
  }
  const closeLink = () => {
    pace.lost()
    if (rest !== null) clearTimer(rest)
    rest = null
    const old = link
    link = null
    gate?.reset()
    gate = null
    old?.stop()
    if (old) settle('off')
  }
  const settled = ({ steady, refused }) => {
    failures = steady ? 1 : failures + 1
    if (!link || (!refused && failures < LINK_MAX_FAILURES)) return
    log('[ASN]', refused ? '常駐連線被後台拒絕，先只用門鈴' : `常駐連線連續失敗 ${failures} 次，先只用門鈴`)
    failures = 0
    gate.reset()
    link.stop()
    if (refused) settle('off')
    rest = setTimer(() => { rest = null; link?.start() }, LINK_REST_MS)
  }
  const openLink = () => {
    failures = 0
    const transport = createLinkTransport({ url: linkUrl(base), fetchToken, makeSocket, setTimer, clearTimer, now, random, onSettled: settled, log })
    const sink = frame => {
      if (frame.t === 'cmd') { log('[ASN]', '網頁沒有本機指令，略過一則常駐連線的指令'); return }
      if (frame.t === 'resync') { void gate?.start(true); return }
      announce(newsOfFrame(frame))
    }
    link = makeLink({
      transport, sink,
      store: createCursorStore({ node, storage }),
      clock: { now, after: (ms, fn) => setTimer(fn, ms), cancel: clearTimer },
      onFallback: reason => { pace.lost(); if (reason === 'replaced') replaced() },
    })
    const { open, onopen, onclose, send } = transport
    gate = createResumeGate({
      resume: createResume({ backend, store: kept, deliver: announce }),
      pass: transport.onmessage,
      resynced: seq => link?.resynced(seq),
      onFail: e => { log('[ASN]', `常駐連線補漏失敗，改用原本的拉信：${String(e?.message ?? e)}`); announce(newsOf(null)) },
      onReady: () => { pace.ready(); settle('up') },
    })
    transport.open = () => { waiting(); return open() }
    const { receive } = gate
    transport.onmessage = frame => { receive(frame); pace.heard(frame) }
    transport.send = frame => { pace.sent(frame); send(frame) }
    transport.onopen = () => { quietUntil = 0; onopen(); void gate?.start() }
    transport.onclose = code => { pace.lost(); gate?.reset(); onclose(code) }
    link.start()
  }
  const ask = async (action, parts, retry) => {
    try { return await link.request(action, parts, { retry }) } catch (e) { quietUntil = now() + LINK_REST_MS; throw e }
  }
  const watch = () => {
    if (hide !== null) clearTimer(hide)
    hide = null
    if (screen.visible()) seat.queue()
    else hide = setTimer(() => { hide = null; seat?.leave() }, LINK_HIDDEN_MS)
  }
  const stop = (pull = false) => {
    pace.lost(pull)
    node = ''
    if (hide !== null) clearTimer(hide)
    hide = null
    unwatch?.()
    unwatch = null
    const old = seat
    seat = null
    old?.close()
    closeLink()
  }
  return {
    configure(who) {
      uplinkOn = who?.web_uplink === true
      const next = who?.web_link === true && typeof who.node === 'string' ? who.node : ''
      if (next === node) return
      stop(true)
      if (!next) return
      if (!locks || !makeChannel) { log('[ASN]', '這個瀏覽器做不到只留一個分頁連線，照舊只用門鈴'); return }
      node = next
      kept = createResumeStore({ node, storage, log })
      pace.joined()
      try {
        seat = createTabSeat({ name: seatName(node), locks, makeChannel, onTaken: () => { pace.taken(); openLink() }, onLeft: closeLink, onNews: news => (news?.pace ? pace.hear(news.pace) : take(newsOf(news))), log })
        unwatch = screen.onVisibility(watch)
        seat.queue()
        watch()
      } catch (e) {
        log('[ASN]', `常駐連線準備失敗，照舊只用門鈴：${String(e?.message ?? e)}`)
        stop()
      }
    },
    stop: () => stop(),
    wake() { if (link && link.state() !== 'connected' && shown !== 'replaced') { closeLink(); openLink() } },
    retry() { if (link && link.state() !== 'connected') { closeLink(); pressedAt = now(); openLink() } },
    uplink: () => (uplinkOn && now() >= quietUntil && link?.state() === 'connected' ? { request: ask } : null),
    state: () => link?.state() ?? (seat ? 'waiting' : 'off'),
  }
}
