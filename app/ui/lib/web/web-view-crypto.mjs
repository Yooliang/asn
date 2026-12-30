const te = new TextEncoder()
const td = new TextDecoder('utf-8', { fatal: true })
const subtle = () => globalThis.crypto.subtle

export const MAX_LIFETIME_SECS = 630
export const BAD_FRAMES_END = 5
export const INPUT_MAX_DATA_BYTES = 4 * 1024
export const INPUT_CALL_MAX_BYTES = 256 * 1024
const KDF_LABEL = 'asn-view-key-v1'
const SUB_SALT = 'asn-view-sub-v1'
export const INPUT_KEY_LABEL = 'asn-view-input-d2t-v1'
const NONCE_LEN = 12
const SEQ_LEN = 8
const END_CODE_MAX = 32

export function b64url(bytes) {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function unb64url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('bad_format')
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4))
  const out = Uint8Array.from(bin, c => c.charCodeAt(0))
  if (b64url(out) !== text) throw new Error('bad_format')
  return out
}

async function coded(code, run) {
  try {
    return await run()
  } catch {
    throw new Error(code)
  }
}

const MAX_SEQ = 2n ** 64n - 1n

function seqOf(seq) {
  const n = typeof seq === 'bigint' ? seq : Number.isSafeInteger(seq) ? BigInt(seq) : -1n
  if (n < 1n || n > MAX_SEQ) throw new Error('bad_seq')
  return n
}

const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function sessionLines(s) {
  return [s.id, s.dNode, s.tNode, s.window, s.scope, String(s.expiresS)].join('\n')
}

export const dMessage = (s, dEph) => te.encode(`asn-view-start-v1\n${sessionLines(s)}\n${dEph}`)
export const tMessage = (s, dEph, tEph) => te.encode(`asn-view-accept-v1\n${sessionLines(s)}\n${dEph}\n${tEph}`)

export function liveAt(s, nowS) {
  return (s.scope === 'view' || s.scope === 'input') && Number.isSafeInteger(s.expiresS) && s.expiresS > nowS && s.expiresS <= nowS + MAX_LIFETIME_SECS
}

export async function newDeviceKey() {
  return coded('unsupported', () => subtle().generateKey({ name: 'Ed25519' }, false, ['sign']))
}

export async function publicB64(publicKey) {
  return b64url(new Uint8Array(await subtle().exportKey('raw', publicKey)))
}

export async function verifySig(pubB64, msg, sigB64) {
  try {
    const key = await subtle().importKey('raw', unb64url(pubB64), { name: 'Ed25519' }, false, ['verify'])
    return await subtle().verify({ name: 'Ed25519' }, key, unb64url(sigB64), msg)
  } catch {
    return false
  }
}

async function eph() {
  const pair = await coded('unsupported', () => subtle().generateKey({ name: 'X25519' }, false, ['deriveBits']))
  return { privateKey: pair.privateKey, publicB64: await publicB64(pair.publicKey) }
}

export async function viewCryptoWorks() {
  try {
    await Promise.all([newDeviceKey(), eph()])
    return true
  } catch (e) {
    console.warn('[ASN]', `web view crypto missing: ${String(e?.message ?? e)}`)
    return false
  }
}

async function sessionKeyFrom(raw) {
  try {
    const [aes, hkdf] = await coded('unsupported', () =>
      Promise.all([subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']), subtle().importKey('raw', raw, 'HKDF', false, ['deriveBits'])]),
    )
    return { aes, hkdf }
  } finally {
    raw.fill(0)
  }
}

async function hkdf32(baseKey, salt, info) {
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, baseKey, 256))
}

export async function deriveFromShared(shared, s, dEph, tEph) {
  const base = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveBits'])
  const info = join(te.encode(KDF_LABEL), te.encode(sessionLines(s)), te.encode(dEph), te.encode(tEph))
  return sessionKeyFrom(await hkdf32(base, te.encode(s.id), info))
}

export async function subKey(key, label) {
  return sessionKeyFrom(await hkdf32(key.hkdf, te.encode(SUB_SALT), te.encode(label)))
}

export async function dStart(signKey, s, nowS) {
  if (!liveAt(s, nowS)) throw new Error('bad_expiry')
  const e = await eph()
  const sig = new Uint8Array(await subtle().sign({ name: 'Ed25519' }, signKey, dMessage(s, e.publicB64)))
  return { eph: e, dSig: b64url(sig) }
}

export async function dFinish(tPub, e, s, tEph, tSig, nowS) {
  if (!liveAt(s, nowS)) throw new Error('expired')
  if (!(await verifySig(tPub, tMessage(s, e.publicB64, tEph), tSig))) throw new Error('bad_signature')
  const shared = await coded('bad_peer_key', async () => {
    const peer = await subtle().importKey('raw', unb64url(tEph), { name: 'X25519' }, false, [])
    return new Uint8Array(await subtle().deriveBits({ name: 'X25519', public: peer }, e.privateKey, 256))
  })
  try {
    return await deriveFromShared(shared, s, e.publicB64, tEph)
  } finally {
    shared.fill(0)
  }
}

const frameAad = (id, seq) => te.encode(`asn-view-frame-v1|${id}|t2d|${seq}`)
const inputAad = (id, seq) => te.encode(`asn-view-input-v1|${id}|d2t|${seq}`)

async function openWire(key, aad, wire) {
  const raw = unb64url(wire)
  if (raw.length < SEQ_LEN + NONCE_LEN) throw new Error('bad_format')
  const seq = new DataView(raw.buffer, raw.byteOffset, SEQ_LEN).getBigUint64(0)
  if (seq < 1n) throw new Error('bad_format')
  const iv = raw.slice(SEQ_LEN, SEQ_LEN + NONCE_LEN)
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: aad(seq), tagLength: 128 }, key.aes, raw.slice(SEQ_LEN + NONCE_LEN))
    return { seq, plain: new Uint8Array(plain) }
  } catch {
    throw new Error('cannot_open')
  }
}

export async function sealWire(key, aad, seq, plain) {
  const n = seqOf(seq)
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_LEN))
  const head = new Uint8Array(SEQ_LEN)
  new DataView(head.buffer).setBigUint64(0, n)
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key.aes, plain))
  return b64url(join(head, iv, cipher))
}

export const openFrame = (key, sessionId, wire) => openWire(key, seq => frameAad(sessionId, seq), wire)

export function filterFrame(raw) {
  const cs = Array.from(String(raw))
  let out = ''
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i]
    if (c === '\x1b') {
      const n = cs[++i]
      if (n === '[') {
        let params = ''
        let last = null
        while (++i < cs.length) {
          const p = cs[i]
          if (p >= '\x40' && p <= '\x7e') {
            last = p
            break
          }
          params += p
        }
        if (last === 'm' && params.length <= 64 && /^[0-9;:]*$/.test(params)) out += `\x1b[${params}m`
      } else if (n === '(') {
        if (cs[++i] === 'B') out += '\x1b(B'
      } else if (n === ']' || n === 'P' || n === 'X' || n === '^' || n === '_') {
        while (++i < cs.length) {
          if (cs[i] === '\x07') break
          if (cs[i] === '\x1b' && cs[i + 1] === '\\') {
            i++
            break
          }
        }
      }
      continue
    }
    if (c === '\n' || c === '\r' || c === '\t') {
      out += c
      continue
    }
    const code = c.codePointAt(0)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue
    out += c
  }
  return out
}

const U32 = 2 ** 32 - 1
const count = x => Number.isSafeInteger(x) && x >= 0
const optCount = x => x === undefined || x === null || count(x)

function frameOf(f) {
  if (!f || typeof f !== 'object' || typeof f.text !== 'string') return null
  if (!Number.isSafeInteger(f.cursor_x) || !Number.isSafeInteger(f.cursor_y)) return null
  if (!count(f.cols) || !count(f.rows) || f.cols > U32 || f.rows > U32 || !optCount(f.ack) || !optCount(f.keys_dropped)) return null
  const out = { text: filterFrame(f.text), cursor_x: f.cursor_x, cursor_y: f.cursor_y, cols: f.cols, rows: f.rows }
  if (count(f.ack)) out.ack = f.ack
  if (count(f.keys_dropped)) out.keys_dropped = f.keys_dropped
  return out
}
const endCodeOk = code => typeof code === 'string' && code.length > 0 && code.length <= END_CODE_MAX && /^[a-z_]+$/.test(code)

export function createReceiver(key, sessionId) {
  let lastSeq = 0n
  let bad = 0
  return {
    async receive(wire) {
      let got
      try {
        const { seq, plain } = await openFrame(key, sessionId, wire)
        const f = frameOf(JSON.parse(td.decode(plain)))
        if (!f) throw new Error('bad_format')
        got = { seq, f }
      } catch {
        bad += 1
        return bad >= BAD_FRAMES_END ? { kind: 'too_many_bad' } : { kind: 'dropped' }
      }
      if (got.seq <= lastSeq) return { kind: 'dropped' }
      bad = 0
      lastSeq = got.seq
      return { kind: 'frame', seq: got.seq, frame: got.f }
    },
    async receiveEnd(wire) {
      try {
        const { seq, plain } = await openFrame(key, sessionId, wire)
        if (seq <= lastSeq) return null
        const n = JSON.parse(td.decode(plain))
        if (!endCodeOk(n?.end)) return null
        lastSeq = seq
        return n.end
      } catch {
        return null
      }
    },
  }
}

export function checkInput(data) {
  if (typeof data !== 'string' || data.length === 0) throw new Error('empty_input')
  if (!data.isWellFormed()) throw new Error('bad_format')
  if (te.encode(data).length > INPUT_CALL_MAX_BYTES) throw new Error('input_too_long')
  const cs = Array.from(data)
  for (let i = 0; i < cs.length; i++) {
    if (cs[i] === '\x1b' && [']', 'P', 'X', '^', '_'].includes(cs[i + 1])) throw new Error('not_a_key')
    const code = cs[i].codePointAt(0)
    if (code >= 0x80 && code <= 0x9f) throw new Error('not_a_key')
  }
}

export async function sealInput(inputKey, sessionId, seq, data, paste = false) {
  checkInput(data)
  if (te.encode(data).length > INPUT_MAX_DATA_BYTES) throw new Error('input_too_long')
  const n = seqOf(seq)
  return sealWire(inputKey, inputAad(sessionId, n), n, te.encode(JSON.stringify(paste ? { d: data, p: true } : { d: data })))
}
