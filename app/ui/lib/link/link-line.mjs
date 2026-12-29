import { LINK_VERSION_NOTES, makeLink } from './link-core.mjs'

export const LINK_PROTOCOL = 'asn-link.v1'
export const LINK_RENEW_MS = 25 * 60_000
export const LINK_RENEW_RETRY_MS = 60_000
export const LINK_OPEN_TIMEOUT_MS = 20_000
export const LINK_STEADY_MS = 60_000
export const LINK_MAX_FAILURES = 8
export const LINK_REST_MS = 5 * 60_000
export const PACE_SLOW = Object.freeze({ mail_ms: 10 * 60_000, for_ms: 150_000, pull: false })

const REFUSED = new Set([401, 403, 404])
export const socketOrigin = base => {
  const u = new URL(base)
  return `${u.protocol === 'http:' ? 'ws' : 'wss'}://${u.host}`
}
export const linkUrl = base => `${socketOrigin(base)}/link`

export function neverBack(now) {
  let last = -Infinity, shift = 0
  return () => {
    const raw = now()
    if (raw + shift < last) shift = last - raw
    return (last = raw + shift)
  }
}

function createLinkTransport({ url, fetchToken, makeSocket, setTimer, clearTimer, now, random, spreadMs, pack, unpack, onDial, onOpen, onLost, onSettled, accept, log }) {
  let round = 0
  let again = false
  let socket = null
  let timer = null
  let openedAt = null
  let top = 0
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
    onLost()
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
    if (Number.isSafeInteger(frame?.seq)) top = Math.max(top, frame.seq)
    if (!accept(frame)) return
    try { transport.onmessage(unpack(frame)) } catch (e) { log('[ASN]', `常駐連線收到的訊息沒處理成功：${String(e?.message ?? e)}`) }
  }
  const transport = {
    onopen: () => {},
    onclose: () => {},
    onmessage: () => {},
    top: () => top,
    async open() {
      onDial()
      drop()
      const mine = round
      if (again && spreadMs > 0) await new Promise(res => arm(res, random() * spreadMs))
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
      socket.onopen = () => { openedAt = now(); arm(renew, LINK_RENEW_MS); transport.onopen(); onOpen() }
      socket.onmessage = ev => receive(ev.data)
      socket.onclose = ev => end(ev?.code)
    },
    send(frame) {
      if (socket && openedAt !== null) socket.send(JSON.stringify(pack(frame)))
    },
    close: drop,
  }
  return transport
}

export function createLinkLine({
  base, askToken, sink, store, hello, accept = () => true, through = pass => pass, pack = frame => frame, unpack = frame => frame, spreadMs = 0,
  onDial = () => {}, onOpen = () => {}, onLost = () => {}, onRest = () => {}, onFallback = () => {},
  makeSocket = (url, protocols) => new globalThis.WebSocket(url, protocols),
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), now = () => Date.now(), random = Math.random, log = console.warn,
}) {
  let running = false
  let rest = null
  let failures = 0
  let mismatched = false
  const note = ({ t, why }) => {
    if (t === 'agreed' && mismatched) log('[ASN]', '版本對上了，恢復即時連線')
    if (why && !mismatched) log('[ASN]', LINK_VERSION_NOTES[why])
    mismatched = t !== 'agreed' && (mismatched || Boolean(why))
  }
  const onSettled = ({ steady, refused }) => {
    failures = steady ? 1 : failures + 1
    if (!running || (!refused && failures < LINK_MAX_FAILURES)) return
    log('[ASN]', refused ? '常駐連線被後台拒絕，先只用門鈴' : `常駐連線連續失敗 ${failures} 次，先只用門鈴`)
    failures = 0
    onRest(refused)
    link.stop()
    rest = setTimer(() => { rest = null; link.start() }, LINK_REST_MS)
  }
  const fetchToken = async () => {
    const token = (await askToken())?.token
    if (typeof token !== 'string' || !token) throw new Error('後台沒給連線憑證')
    return token
  }
  const transport = createLinkTransport({ url: linkUrl(base), fetchToken, makeSocket, setTimer, clearTimer, now, random, spreadMs, pack, unpack, onDial, onOpen, onLost, onSettled, accept, log })
  const link = makeLink({ transport, sink, store, hello, note, onFallback, clock: { now: neverBack(now), after: (ms, fn) => setTimer(fn, ms), cancel: clearTimer } })
  transport.onmessage = through(transport.onmessage)
  return {
    start() { running = true; link.start() },
    stop() {
      running = false
      if (rest !== null) clearTimer(rest)
      rest = null
      link.stop()
    },
    state: () => link.state(),
    top: () => transport.top(),
    request: (action, body, opts) => link.request(action, body, opts),
    resynced: seq => link.resynced(seq),
  }
}

const normal = pull => ({ mail_ms: null, for_ms: 0, pull })

export function createLinkPace({ steadyMs, now, show, since = (at, t) => t - at, tell = () => {} }) {
  let listenFrom = now()
  let calmFrom = null
  let beatAt = 0
  let unanswered = false
  let leading = false
  let slow = false
  const apply = p => {
    const on = p.mail_ms !== null
    if (!on && !slow) return
    slow = on
    show(p)
  }
  const restore = pull => {
    if (leading) tell(normal(pull))
    leading = false
    apply(normal(pull))
  }
  const shaken = () => { calmFrom = now(); restore(true) }
  return {
    joined() { listenFrom = now() },
    hear(p) {
      if (!(p?.mail_ms > 0)) apply(normal(p?.pull === true))
      else if (now() - listenFrom >= steadyMs) apply(PACE_SLOW)
    },
    taken() { leading = true; restore(true) },
    ready() { if (calmFrom === null) { calmFrom = now(); beatAt = calmFrom } },
    retell() { if (slow) show(PACE_SLOW) },
    lost(pull = true) { calmFrom = null; unanswered = false; restore(pull) },
    sent(frame) {
      if (frame?.t !== 'ping') return
      if (unanswered && calmFrom !== null) shaken()
      unanswered = true
    },
    heard(frame) {
      if (frame?.t !== 'pong') return
      unanswered = false
      if (calmFrom === null) return
      if (since(beatAt, now()) > PACE_SLOW.for_ms) shaken()
      beatAt = now()
      if (beatAt - calmFrom < steadyMs) return
      leading = true
      tell(PACE_SLOW)
      apply(PACE_SLOW)
    },
  }
}
