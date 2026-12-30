import { t } from '../i18n/t.mjs'
import { INPUT_MAX_DATA_BYTES, checkInput, sealInput } from './web-view-crypto.mjs'

export const INPUT_EVENT = 'input'
export const MAX_DATA_BYTES = INPUT_MAX_DATA_BYTES
export const MAX_PER_SEC = 50
export const MAX_TOTAL_BYTES = 1024 * 1024
export const GAP_END_MS = 5_000
export const RESEND_MS = 1_000
export const RESEND_CHECK_MS = 300
export const MAX_TYPING = 1
export const FREE_CHECK_MS = 100
export const FREE_WAIT_MS = 5_000

const te = new TextEncoder()
const td = new TextDecoder()

export function splitChunks(text, max) {
  const bytes = te.encode(text)
  const out = []
  let at = 0
  while (at < bytes.length) {
    if (bytes.length - at <= max) {
      out.push(td.decode(bytes.subarray(at)))
      break
    }
    let cut = at + max
    while (cut > at && (bytes[cut] & 0xc0) === 0x80) cut -= 1
    if (cut > at && bytes[cut - 1] === 0x1b) cut -= 1
    if (cut === at) {
      cut = at + 1
      while (cut < bytes.length && (bytes[cut] & 0xc0) === 0x80) cut += 1
    }
    out.push(td.decode(bytes.subarray(at, cut)))
    at = cut
  }
  return out
}

function createRate() {
  let sec = -1
  let n = 0
  const roll = nowMs => {
    const s = Math.floor(nowMs / 1000)
    if (s !== sec) {
      sec = s
      n = 0
    }
  }
  return {
    room(nowMs, k) {
      roll(nowMs)
      return n + k <= MAX_PER_SEC
    },
    take(nowMs, k) {
      if (!this.room(nowMs, k)) return false
      n += k
      return true
    },
  }
}

const settled = () => undefined

function checked(data, log) {
  try {
    checkInput(data)
  } catch (e) {
    const code = String(e?.message ?? e)
    log('[ASN]', `web input refused: ${code}`)
    if (code === 'empty_input') throw new Error(t('view_input.empty'))
    if (code === 'input_too_long') throw new Error(t('view_input.call_too_long'))
    throw new Error(t('view_input.not_a_key'))
  }
}

export function createOutbox(inputKey, sessionId, log = console.warn) {
  let next = 0
  let total = 0
  const unacked = []
  const rate = createRate()
  let queue = Promise.resolve()
  const pushNow = async (data, paste, nowMs) => {
    checked(data, log)
    const parts = splitChunks(data, MAX_DATA_BYTES)
    if (parts.length === 0) throw new Error(t('view_input.empty'))
    const size = te.encode(data).length
    if (total + size > MAX_TOTAL_BYTES) throw new Error(t('view_input.too_much'))
    if (parts.length > MAX_PER_SEC) throw new Error(t('view_input.too_long'))
    if (!rate.room(nowMs, parts.length)) throw new Error(t('view_input.too_fast'))
    const sealed = []
    try {
      for (let i = 0; i < parts.length; i++) sealed.push([next + 1 + i, await sealInput(inputKey, sessionId, next + 1 + i, parts[i], paste)])
    } catch (e) {
      log('[ASN]', `web input seal failed: ${String(e?.message ?? e)}`)
      throw new Error(t('view_input.not_sent'))
    }
    if (!rate.take(nowMs, parts.length)) throw new Error(t('view_input.too_fast'))
    next += parts.length
    total += size
    for (const [seq, wire] of sealed) unacked.push({ seq, wire, firstMs: nowMs, sentMs: nowMs })
    return sealed.map(([, wire]) => wire)
  }
  return {
    push(data, paste, nowMs) {
      const run = queue.then(() => pushNow(data, paste, nowMs))
      queue = run.then(settled, settled)
      return run
    },
    ack(applied) {
      while (unacked.length && unacked[0].seq <= applied) unacked.shift()
    },
    resend(nowMs) {
      const out = []
      for (const p of unacked) {
        if (nowMs - p.sentMs >= RESEND_MS) {
          p.sentMs = nowMs
          out.push(p.wire)
        }
      }
      return out
    },
    stalled(nowMs) {
      return unacked.length > 0 && nowMs - unacked[0].firstMs > GAP_END_MS
    },
    waiting() {
      return unacked.length
    },
  }
}

export function createTypingSlots({ log = console.warn, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), onStall = () => {}, live = () => true } = {}) {
  const slots = new Map()
  const usable = (id, slot) => slots.get(id) === slot && slot.outbox !== null && !slot.stalled && live(id)
  const deliver = (slot, wires) => {
    for (const w of wires) slot.channel.send(INPUT_EVENT, { w })
  }
  const watch = async (id, slot) => {
    slot.watching = true
    try {
      while (usable(id, slot) && slot.outbox.waiting() > 0) {
        await sleep(RESEND_CHECK_MS)
        if (!usable(id, slot)) return
        const at = now()
        if (slot.outbox.stalled(at)) {
          slot.stalled = true
          onStall(id)
          return
        }
        deliver(slot, slot.outbox.resend(at))
      }
    } catch (e) {
      log('[ASN]', `web input resend failed: ${String(e?.message ?? e)}`)
    } finally {
      slot.watching = false
    }
  }
  return {
    async freed() {
      for (let waited = 0; waited < FREE_WAIT_MS && [...slots.keys()].some(id => !live(id)); waited += FREE_CHECK_MS) await sleep(FREE_CHECK_MS)
    },
    reserve(id) {
      if (slots.size >= MAX_TYPING) throw new Error(t('view_input.too_many'))
      slots.set(id, { outbox: null, channel: null, stalled: false, watching: false })
    },
    open(id, outbox, channel) {
      const slot = slots.get(id)
      if (slot) Object.assign(slot, { outbox, channel })
    },
    ack(id, applied) {
      slots.get(id)?.outbox?.ack(applied)
    },
    async send(id, data, paste) {
      const slot = slots.get(id)
      if (!slot || !usable(id, slot)) throw new Error(t('view_input.not_open'))
      const wires = await slot.outbox.push(data, paste === true, now())
      if (!usable(id, slot)) throw new Error(t('view_input.not_open'))
      deliver(slot, wires)
      if (!slot.watching) void watch(id, slot)
    },
    close(id) {
      const stalled = slots.get(id)?.stalled === true
      slots.delete(id)
      return stalled
    },
    count: () => slots.size,
  }
}
