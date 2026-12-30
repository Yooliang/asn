import assert from 'node:assert/strict'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'
import { VIEW_SECS, createWebRemoteViews } from '../../ui/lib/web/web-view-session.mjs'
import { END_EVENT } from '../../ui/lib/term/term-remote.mjs'

const subtle = globalThis.crypto.subtle
export const te = new TextEncoder()
export const tick = () => new Promise(r => setImmediate(r))

export async function until(what, ok) {
  const end = Date.now() + 10_000
  while (Date.now() < end) {
    if (await ok()) return
    await tick()
  }
  assert.fail(`等不到：${what}`)
}

let halted = 0
export const haltRigs = () => { halted += 1 }

export async function rig({ signed = true, badSig = false, failReports = false, clock, nearEnd = false, hold = false, wait = false } = {}) {
  const born = halted
  const advance = failReports || nearEnd || wait
  const t = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])
  const calls = []
  const events = []
  const logs = []
  const state = { status: 'requested', report: null, key: null, onEvent: null, closed: 0, session: null, sent: [], offline: false }
  let time = clock ?? Date.UTC(2026, 11, 28, 4, 0, 0)
  const api = async (action, body) => {
    calls.push([action, body])
    if (action === 'term_view_start') {
      state.session = { id: body.id, dNode: 'web-1', tNode: body.to_node, window: body.window_name, scope: body.scope, expiresS: Math.floor(Date.parse(body.expires_at) / 1000) }
      const e = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
      const tEph = c.b64url(new Uint8Array(await subtle.exportKey('raw', e.publicKey)))
      const signer = badSig ? (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])).privateKey : t.privateKey
      const tSig = c.b64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, signer, c.tMessage(state.session, body.d_eph_pub, tEph))))
      const peer = await subtle.importKey('raw', c.unb64url(body.d_eph_pub), { name: 'X25519' }, false, [])
      const shared = new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: peer }, e.privateKey, 256))
      state.key = await c.deriveFromShared(shared, state.session, body.d_eph_pub, tEph)
      state.report = { status: 'accepted', t_eph_pub: tEph, t_sig: tSig }
      return { id: body.id, topic: 'tv_topic', to_pub: await c.publicB64(t.publicKey), to_signed: signed }
    }
    if (action === 'term_view_report') {
      if (failReports) throw new Error('HTTP 502')
      return state.status === 'requested' ? { status: 'requested' } : state.status === 'ended' ? { status: 'ended', end_reason: state.endReason } : state.report
    }
    return {}
  }
  const views = createWebRemoteViews({
    api,
    signKey: async () => (await c.newDeviceKey()).privateKey,
    meNode: () => 'web-1',
    openChannel: ({ topic, onEvent }) => {
      assert.equal(topic, 'tv_topic')
      state.onEvent = onEvent
      return { send: (event, payload) => { state.sent.push([event, payload]); return !state.offline }, close: () => { state.closed += 1 } }
    },
    emit: (name, payload) => events.push([name, payload]),
    log: (...a) => logs.push(a.join(' ')),
    now: () => time,
    sleep: async ms => { if (hold || halted !== born) await new Promise(() => {}); if (advance) time += nearEnd ? (VIEW_SECS - 2) * 1000 : ms; await tick() },
  })
  const frame = async (seq, obj) => c.sealWire(state.key, te.encode(`asn-view-frame-v1|${state.session.id}|t2d|${seq}`), seq, te.encode(JSON.stringify(obj)))
  return { views, calls, events, logs, state, frame, advance: ms => { time += ms } }
}

export const FRAME = { text: 'hi\x1b]0;x\x07 \x1b[31mred', cursor_x: 1, cursor_y: 2, cols: 80, rows: 24 }
export const ended = r => r.events.filter(([n]) => n === END_EVENT)

export async function openInput(ik, id, wire) {
  const raw = c.unb64url(wire)
  const seq = new DataView(raw.buffer, raw.byteOffset, 8).getBigUint64(0)
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(8, 20), additionalData: te.encode(`asn-view-input-v1|${id}|d2t|${seq}`), tagLength: 128 }, ik.aes, raw.slice(20))
  return { seq: Number(seq), keys: JSON.parse(new TextDecoder().decode(plain)) }
}
