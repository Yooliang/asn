import { CATALOG } from '../i18n/catalog.mjs'
import { t } from '../i18n/t.mjs'
import { sinceMs } from '../core/paced-query.mjs'
import { isConnectFailed } from '../notice/plain-errors.mjs'
import { END_EVENT, FRAME_EVENT } from '../term/term-remote.mjs'
import { broadcastFrame, heartbeatFrame, joinFrame, realtimeUrl } from './web-bell.mjs'
import { INPUT_KEY_LABEL, createReceiver, dFinish, dStart, subKey } from './web-view-crypto.mjs'
import { createOutbox, createTypingSlots } from './web-view-input.mjs'

export const VIEW_SECS = 600
export const MAX_OPEN = 3
export const REPORT_EVERY_S = 15
export const WAIT_ACCEPT_EVERY_S = 1
export const WAIT_ACCEPT_FOR_S = 60
export const WAIT_ACCEPT_GIVE_UP_S = 120
export const LOST_AFTER_MS = 90_000
export const CHANNEL_HEARTBEAT_MS = 25_000
export const CHANNEL_RETRY_MIN_MS = 1_000
export const CHANNEL_RETRY_MAX_MS = 30_000

const END_ALIAS = { ended: 'viewer_ended', input_stopped: 'input_stalled' }

export function endText(reason) {
  const code = END_ALIAS[reason] ?? reason
  return Object.hasOwn(CATALOG, `view_end.${code}`) ? t(`view_end.${code}`) : t('view_end.other')
}

export const reportWaitS = (accepted, waitedS) => (!accepted && waitedS < WAIT_ACCEPT_FOR_S ? WAIT_ACCEPT_EVERY_S : REPORT_EVERY_S)

export const acceptTimedOut = (accepted, waitedS) => !accepted && waitedS >= WAIT_ACCEPT_GIVE_UP_S

export function stepOf(report) {
  const s = k => (typeof report?.[k] === 'string' ? report[k] : null)
  switch (s('status')) {
    case 'ended': return { kind: 'ended', reason: s('end_reason') ?? 'ended' }
    case 'requested': return { kind: 'waiting' }
    case 'accepted':
    case 'watching':
    case 'paused': return s('t_eph_pub') && s('t_sig') ? { kind: 'accepted', tEph: s('t_eph_pub'), tSig: s('t_sig') } : { kind: 'waiting' }
    default: return { kind: 'ended', reason: 'gone' }
  }
}

const isoSecs = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const cleanMachine = m => Array.from(String(m ?? '')).filter(c => c.codePointAt(0) >= 0x20 && c !== '\x7f').slice(0, 64).join('')

export function broadcastOf(text, topic) {
  let m
  try {
    m = JSON.parse(text)
  } catch {
    return { kind: 'other' }
  }
  if (m?.topic !== `realtime:${topic}`) return { kind: 'other' }
  if (m.event === 'phx_reply') return { kind: m.payload?.status === 'ok' ? 'joined' : 'down' }
  if (m.event === 'phx_error' || m.event === 'phx_close') return { kind: 'down' }
  if (m.event === 'broadcast' && typeof m.payload?.event === 'string') return { kind: 'broadcast', event: m.payload.event, payload: m.payload.payload ?? {} }
  return { kind: 'other' }
}

export function startErrorText(code, scope = 'view') {
  switch (code) {
    case 'clock_off':
      return t('view_start.clock_off')
    case 'busy':
      return scope === 'input' ? t('view_start.busy_typing') : t('view_start.busy')
    case 'rate_limited':
      return t('view_start.rate_limited')
    case 'not_found':
      return t('view_start.not_found')
    case 'no_key':
      return t('view_start.no_key')
    case 'unsupported':
      return t('view_start.target_old')
    case 'forbidden':
      return t('view_start.forbidden')
    default:
      return t('view_start.failed')
  }
}

export function createViewChannel({ base, anon, topic, onEvent, makeSocket = url => new globalThis.WebSocket(url), setTimer = setTimeout, clearTimer = clearTimeout, setBeat = setInterval, clearBeat = clearInterval, log = console.warn }) {
  let socket = null
  let beat = null
  let retry = null
  let closed = false
  let backoff = CHANNEL_RETRY_MIN_MS
  let ref = 1
  let unanswered = false
  const drop = () => {
    if (beat !== null) clearBeat(beat)
    beat = null
    const s = socket
    socket = null
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null
      try {
        s.close()
      } catch (e) {
        log('[ASN]', `web view channel close failed: ${String(e?.message ?? e)}`)
      }
    }
  }
  const again = () => {
    drop()
    if (closed) return
    retry = setTimer(() => {
      retry = null
      connect()
    }, backoff)
    backoff = Math.min(backoff * 2, CHANNEL_RETRY_MAX_MS)
  }
  const beatOn = s => {
    if (unanswered) {
      log('[ASN]', 'web view channel heartbeat unanswered, reconnecting')
      again()
      return
    }
    unanswered = true
    s.send(heartbeatFrame(ref++))
  }
  function connect() {
    if (closed) return
    let s
    try {
      s = makeSocket(realtimeUrl(base, anon))
    } catch (e) {
      log('[ASN]', `web view channel connect failed: ${String(e?.message ?? e)}`)
      again()
      return
    }
    socket = s
    unanswered = false
    s.onopen = () => s.send(joinFrame(topic, ref++))
    s.onmessage = ev => {
      unanswered = false
      const r = broadcastOf(String(ev.data), topic)
      if (r.kind === 'joined') {
        backoff = CHANNEL_RETRY_MIN_MS
        if (beat === null) beat = setBeat(() => beatOn(s), CHANNEL_HEARTBEAT_MS)
      } else if (r.kind === 'broadcast') onEvent(r.event, r.payload)
      else if (r.kind === 'down') again()
    }
    s.onclose = () => again()
    s.onerror = () => again()
  }
  connect()
  return {
    send(event, payload) {
      if (closed || beat === null) return false
      try {
        socket.send(broadcastFrame(topic, event, payload, ref++))
        return true
      } catch (e) {
        log('[ASN]', `web view channel send failed: ${String(e?.message ?? e)}`)
        return false
      }
    },
    close() {
      closed = true
      if (retry !== null) clearTimer(retry)
      retry = null
      drop()
    },
  }
}

export function createWebRemoteViews({ api, signKey, meNode, openChannel, emit, log = console.warn, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), uuid = () => globalThis.crypto.randomUUID() }) {
  const views = new Map()
  const want = id => views.get(id)?.want ?? 'ended'
  const set = (id, w) => {
    const v = views.get(id)
    if (v && v.want !== 'ended') v.want = w
  }
  const setEnd = (id, code) => {
    const v = views.get(id)
    if (v && v.want !== 'ended') {
      v.want = 'ended'
      v.end = code
    }
  }
  const typing = createTypingSlots({ log, now, sleep, onStall: id => set(id, 'ended'), live: id => want(id) !== 'ended' })
  const report = async (id, state) => {
    try {
      return { ok: true, value: await api('term_view_report', { id, state }) }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  }
  const endReport = async id => {
    const r = await report(id, 'ended')
    if (!r.ok) log('[ASN]', `web view: end report not sent: ${r.error}`)
  }

  async function run(id, s, eph, topic, target) {
    let reason = 'failed'
    let channel = null
    let frames = 0
    let why = ''
    let chain = Promise.resolve()
    try {
      reason = await loop()
    } catch (err) {
      why = String(err?.message ?? err)
      reason = 'failed'
    }
    const stalled = typing.close(id)
    channel?.close()
    if (reason !== 'viewer_ended') await endReport(id)
    await chain
    const peerEnd = views.get(id)?.end
    views.delete(id)
    const final = stalled ? 'input_stalled' : peerEnd ?? reason
    try {
      emit(END_EVENT, { id, text: endText(final) })
    } catch (err) {
      log('[ASN]', `web view end event failed: ${String(err?.message ?? err)}`)
    }
    log('[ASN]', `web view end ${id.slice(0, 8)} scope=${s.scope} reason=${final}${why ? ` why=${why}` : ''} frames=${frames}`)

    async function loop() {
      const began = now()
      let failedSince = null
      for (;;) {
        const w = want(id)
        const rep = await report(id, w)
        if (w === 'ended') return 'viewer_ended'
        const at = now()
        if (rep.ok) {
          failedSince = null
          const step = stepOf(rep.value)
          if (step.kind === 'ended') return step.reason
          if (step.kind === 'accepted' && eph) {
            const e = eph
            eph = null
            let key
            let typeKey = null
            try {
              key = await dFinish(target.signPub, e, s, step.tEph, step.tSig, Math.floor(at / 1000))
              if (s.scope === 'input') typeKey = await subKey(key, INPUT_KEY_LABEL)
            } catch (err) {
              why = String(err?.message ?? err)
              return 'rejected'
            }
            const rx = createReceiver(key, id)
            log('[ASN]', `web view ${id.slice(0, 8)}: handshake done, receiving frames`)
            channel = openChannel({
              topic,
              onEvent: (event, payload) => {
                const wire = typeof payload?.w === 'string' ? payload.w : null
                if (!wire) return
                chain = chain.then(async () => {
                  if (want(id) === 'ended') return
                  if (event === 'end') {
                    const code = await rx.receiveEnd(wire)
                    if (code) setEnd(id, code)
                    return
                  }
                  if (event !== 'frame') return
                  const got = await rx.receive(wire)
                  if (got.kind === 'frame') {
                    frames += 1
                    const { text, ack, ...meta } = got.frame
                    if (ack !== undefined) typing.ack(id, ack)
                    if (want(id) === 'watching') emit(FRAME_EVENT, { id, text, meta })
                  } else if (got.kind === 'too_many_bad') setEnd(id, 'bad_frames')
                }).catch(err => log('[ASN]', `web view frame failed: ${String(err?.message ?? err)}`))
                return chain
              },
            })
            if (typeKey) typing.open(id, createOutbox(typeKey, id, log), channel)
          }
        } else {
          failedSince ??= at
          if (sinceMs(failedSince, at) > LOST_AFTER_MS) return 'lost'
        }
        if (s.scope === 'view' && acceptTimedOut(eph === null, Math.floor(Math.max(0, at - began) / 1000))) return 'no_response'
        if (Math.floor(at / 1000) >= s.expiresS) return 'expired'
        const before = want(id)
        const waitS = reportWaitS(eph === null, Math.floor(Math.max(0, now() - began) / 1000))
        for (let i = 0; i < waitS && want(id) === before; i++) await sleep(1000)
      }
    }
  }

  return {
    async start(toNode, partner, machine, scope = 'view') {
      if (scope !== 'view' && scope !== 'input') throw new Error(t('view_start.failed'))
      if (scope === 'input') await typing.freed()
      if (views.size >= MAX_OPEN) throw new Error(t('view_start.too_many'))
      const id = uuid()
      const nowS = Math.floor(now() / 1000)
      const s = { id, dNode: meNode(), tNode: toNode, window: partner, scope, expiresS: nowS + VIEW_SECS }
      if (scope === 'input') typing.reserve(id)
      views.set(id, { want: 'watching', end: null })
      const fail = msg => {
        typing.close(id)
        views.delete(id)
        return new Error(msg)
      }
      const failed = () => fail(t('view_start.failed'))
      let eph, dSig
      try {
        ;({ eph, dSig } = await dStart(await signKey(), s, nowS))
      } catch (e) {
        log('[ASN]', `web view start failed: ${String(e?.message ?? e)}`)
        throw e?.message === 'unsupported' ? fail(t('view_start.unsupported')) : failed()
      }
      let started
      try {
        started = await api('term_view_start', { id, to_node: toNode, window_name: partner, d_eph_pub: eph.publicB64, d_sig: dSig, expires_at: isoSecs(s.expiresS * 1000), scope })
      } catch (e) {
        const msg = String(e?.message ?? e)
        log('[ASN]', `web view start rejected: ${msg}`)
        if (typeof e?.code === 'string' || isConnectFailed(msg)) throw fail(msg)
        throw fail(startErrorText(e?.backendCode || msg.trim().split(/\s+/).at(-1), scope))
      }
      const topic = typeof started?.topic === 'string' ? started.topic : ''
      const toPub = typeof started?.to_pub === 'string' ? started.to_pub : ''
      if (!topic || !toPub) {
        log('[ASN]', 'web view start: backend returned no topic or target key')
        throw failed()
      }
      if (started.to_signed !== true) {
        log('[ASN]', `web view start: target not vouched ${id.slice(0, 8)}`)
        await endReport(id)
        throw fail(t('view_start.not_yours'))
      }
      void run(id, s, eph, topic, { node: toNode, name: cleanMachine(machine), signPub: toPub }).catch(err => log('[ASN]', `web view run failed: ${String(err?.message ?? err)}`))
      return { id, expires_s: s.expiresS, scope, node: toNode }
    },
    async send(id, data, paste) {
      if (want(id) === 'paused') throw new Error(t('view_input.not_shown'))
      await typing.send(id, data, paste)
    },
    pause(id, paused) {
      set(id, paused ? 'paused' : 'watching')
    },
    stop(id) {
      set(id, 'ended')
    },
    endAll(code) {
      const ids = [...views.keys()]
      for (const id of ids) setEnd(id, code)
      return ids
    },
    open: () => views.size,
  }
}
