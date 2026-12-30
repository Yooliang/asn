import { socketOrigin } from '../link/link-line.mjs'

export const BELL_RETRY_BASE_MS = 5_000
export const BELL_RETRY_MAX_MS = 60_000
export const BELL_MAX_FAILURES = 8
export const BELL_HEARTBEAT_MS = 30_000
export const BELL_JOIN_WAIT_MS = 15_000
export const BELL_EVENT = 'relay-bell'
export const BELL_DOWN_TEXT = '即時通知連不上了，新信會稍晚才到。'
export const LINK_DOWN_TEXT = '即時通知暫時不通，新信會稍晚才到。'
export const LINK_REPLACED_TEXT = '即時通知改由另一個開著的 ASN 接收，這裡照樣收得到新信。'
export const BELL_DOWN_ACTION = '重新連線'

export const bellRetryDelay = failures => Math.min(BELL_RETRY_MAX_MS, BELL_RETRY_BASE_MS * 2 ** Math.min(20, Math.max(0, failures - 1)))
export const ringOf = kind => ({ kind: typeof kind === 'string' && /^[a-z_]{1,32}$/.test(kind) ? kind : null })
export const realtimeUrl = (base, anon) => `${socketOrigin(base)}/realtime/v1/websocket?apikey=${encodeURIComponent(anon)}&vsn=1.0.0`
export const joinFrame = (topic, ref) => JSON.stringify({ topic: `realtime:${topic}`, event: 'phx_join', payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [], private: false } }, ref: String(ref), join_ref: '1' })
export const broadcastFrame = (topic, event, payload, ref) => JSON.stringify({ topic: `realtime:${topic}`, event: 'broadcast', payload: { type: 'broadcast', event, payload }, ref: String(ref), join_ref: '1' })
export const heartbeatFrame = ref => JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(ref), join_ref: '1' })

export function classify(text, topic) {
  let m
  try { m = JSON.parse(text) } catch (e) { return { kind: 'other', why: String(e?.message ?? e) } }
  if (m?.event === 'phx_reply' && m.topic === `realtime:${topic}`) return { kind: m.payload?.status === 'ok' ? 'joined' : 'down' }
  if (m?.event === 'broadcast' && m.payload?.event === 'bell') return { kind: 'bell', ring: ringOf(m.payload?.payload?.kind) }
  if (m?.event === 'phx_error' || m?.event === 'phx_close') return { kind: 'down' }
  return { kind: 'other' }
}

export function createBell({ backend, base, anon, emit, onDown, onUp = () => {}, onLost = () => {}, onWho = () => {}, makeSocket = url => new globalThis.WebSocket(url), setTimer = setTimeout, clearTimer = clearTimeout, setBeat = setInterval, clearBeat = clearInterval, log = console.warn }) {
  let failures = 0
  let socket = null
  let retry = null
  let beat = null
  let running = false
  let joinWait = null
  let joinedOnce = false
  let attempt = 0
  let unanswered = false
  let ref = 1
  const doneWaiting = () => { if (joinWait !== null) clearTimer(joinWait); joinWait = null }
  const close = () => {
    attempt += 1
    unanswered = false
    doneWaiting()
    if (beat !== null) clearBeat(beat)
    beat = null
    const s = socket
    socket = null
    if (s) { s.onclose = null; s.onerror = null; s.onmessage = null; try { s.close() } catch (e) { log('[ASN]', `關門鈴連線失敗：${String(e?.message ?? e)}`) } }
  }
  const fail = () => {
    const joined = beat !== null
    close()
    if (!running) return
    if (joined) onLost()
    failures += 1
    if (failures >= BELL_MAX_FAILURES) { running = false; onDown(failures); return }
    retry = setTimer(() => { retry = null; void connect() }, bellRetryDelay(failures))
  }
  const heartbeat = s => {
    if (unanswered) { log('[ASN]', '網頁門鈴的心跳沒有回應，重新連線'); fail(); return }
    unanswered = true
    s.send(heartbeatFrame(ref++))
  }
  async function connect() {
    if (!running || socket) return
    const mine = ++attempt
    let who
    try { who = await backend.call('whoami') } catch (e) { log('[ASN]', `網頁門鈴取不到主題：${String(e?.message ?? e)}`); if (mine === attempt) fail(); return }
    if (!running || mine !== attempt) return
    onWho(who)
    const topic = who?.bell_topic
    if (typeof topic !== 'string' || !topic) { log('[ASN]', '網頁門鈴：後台沒給門鈴主題'); fail(); return }
    let s
    try { s = makeSocket(realtimeUrl(base, anon)) } catch (e) { log('[ASN]', `網頁門鈴連不上：${String(e?.message ?? e)}`); fail(); return }
    socket = s
    joinWait = setTimer(() => { joinWait = null; log('[ASN]', '網頁門鈴連上了卻一直沒接通，重新連線'); fail() }, BELL_JOIN_WAIT_MS)
    s.onopen = () => s.send(joinFrame(topic, ref++))
    s.onmessage = ev => {
      unanswered = false
      const r = classify(String(ev.data), topic)
      if (r.kind === 'joined') { doneWaiting(); failures = 0; onUp(); beat = setBeat(() => heartbeat(s), BELL_HEARTBEAT_MS); emit(BELL_EVENT, { kind: joinedOnce ? null : 'mail' }); joinedOnce = true } else if (r.kind === 'bell') emit(BELL_EVENT, r.ring)
      else if (r.kind === 'down') fail()
      else if (r.why) log('[ASN]', `網頁門鈴收到看不懂的訊息：${r.why}`)
    }
    s.onclose = () => fail()
    s.onerror = () => fail()
  }
  return {
    start() { if (running) return; running = true; joinedOnce = false; failures = 0; void connect() },
    reconnect() { if (!running && failures >= BELL_MAX_FAILURES) { running = true; failures = 0; void connect() } else if (running && !socket && retry === null) void connect() },
    online() {
      if (socket !== null || (!running && failures < BELL_MAX_FAILURES)) return
      if (retry !== null) { clearTimer(retry); retry = null }
      close()
      running = true
      failures = 0
      void connect()
    },
    stop() { running = false; if (retry !== null) clearTimer(retry); retry = null; close() },
    failures: () => failures,
    joined: () => beat !== null,
  }
}
