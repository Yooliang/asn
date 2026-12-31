import { msgOf } from '../notice/plain-errors.mjs'
import { b64url, unb64url } from './web-view-crypto.mjs'

export const VAULT_DB = 'asnWebLedger'
export const VAULT_STORE = 'books'
const SAVE_WAIT_MS = 1000
const ANSWER_WAIT_MS = 2000
const QUIET_WAIT_MS = 30_000
const KEY_BYTES = 32
const IV_BYTES = 12
const te = new TextEncoder()
const td = new TextDecoder('utf-8', { fatal: true })

const openDb = (idb, gone) => new Promise((ok, no) => {
  const req = idb.open(VAULT_DB, 1)
  req.onupgradeneeded = () => { req.result.createObjectStore(VAULT_STORE) }
  req.onerror = () => no(req.error)
  req.onsuccess = () => {
    const base = req.result
    base.onclose = gone
    base.onversionchange = () => { gone(); base.close() }
    ok(base)
  }
})

const inside = (base, mode, run) => new Promise((ok, no) => {
  const t = base.transaction(VAULT_STORE, mode)
  const req = run(t.objectStore(VAULT_STORE))
  t.oncomplete = () => ok(req?.result)
  t.onabort = () => no(t.error ?? req?.error)
})

async function keysFrom(subtle, text) {
  const raw = unb64url(text)
  if (raw.length !== KEY_BYTES) throw new Error('bad_key')
  const base = await subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
  raw.fill(0)
  const derive = (info, alg, uses) => subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: te.encode(info) }, base, alg, false, uses)
  const [box, mac] = await Promise.all([
    derive('asn-web-ledger-box-v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    derive('asn-web-ledger-name-v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
  ])
  return { box, mac }
}

export function createWebVault({ ask, idb = globalThis.indexedDB, crypto = globalThis.crypto, timers = globalThis, log = console.info, saveWaitMs = SAVE_WAIT_MS, answerWaitMs = ANSWER_WAIT_MS, quietWaitMs = QUIET_WAIT_MS }) {
  const subtle = crypto?.subtle
  const pending = new Map()
  let turn = 0, opened = null, soon = null, ready = null, db = null, timer = null, queue = Promise.resolve()
  const say = (what, e) => log('[ASN]', `web ledger ${what}: ${msgOf(e)}`)

  const within = (work, ms = answerWaitMs) => {
    let late
    return Promise.race([work, new Promise((_, no) => { late = timers.setTimeout(() => no(new Error('timed out')), ms) })]).finally(() => timers.clearTimeout(late))
  }
  async function using(mode, run, still = () => true) {
    if (!idb || !subtle) throw new Error('this browser has no place to keep it')
    const base = db ??= openDb(idb, () => { if (db === base) db = null })
    try {
      const got = await base
      return still() ? await inside(got, mode, run) : null
    } catch (e) {
      if (db === base) db = null
      throw e
    }
  }

  async function begin(at) {
    const still = () => at === turn
    const [stored, got] = await Promise.all([using('readonly', s => s.getAllKeys()), ask()])
    if (typeof got?.id !== 'string' || typeof got.key !== 'string') throw new Error('bad_key')
    const keys = await keysFrom(subtle, got.key)
    const mine = `${got.id}/`
    const others = stored.filter(k => !String(k).startsWith(mine))
    if (others.length) await using('readwrite', s => { for (const k of others) s.delete(k) }, still)
    return { mine, still, ...keys }
  }
  function giveUp(at, what, e) {
    if (at !== turn) return null
    opened = Promise.resolve(null)
    pending.clear()
    say(what, e)
    return null
  }
  function open() {
    const at = turn
    return opened ??= within(begin(at), quietWaitMs).then(v => { if (at === turn) ready = v; return v }).catch(e => giveUp(at, 'stays in memory', e))
  }
  function openSoon() {
    const at = turn
    return ready ?? (soon ??= within(open()).catch(e => { if (at === turn) say('is late, reading from the server for now', e); return null }))
  }
  function stopReading(at, e) {
    if (at !== turn) return null
    soon = Promise.resolve(null)
    ready = null
    say('could not be read, reading from the server on this page', e)
    return null
  }
  const placeOf = async (v, name) => v.mine + b64url(new Uint8Array(await subtle.sign('HMAC', v.mac, te.encode(name))))

  async function write(v, name, text) {
    const place = await placeOf(v, name), iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
    const data = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(place) }, v.box, te.encode(text()))
    await using('readwrite', s => s.put({ iv, data }, place), v.still)
  }
  async function flush(at) {
    if (at !== turn) return
    const v = await open()
    if (!v && at === turn) pending.clear()
    while (v?.still() && pending.size) {
      const [name, text] = pending.entries().next().value
      pending.delete(name)
      try { await within(write(v, name, text), quietWaitMs) } catch (e) { giveUp(at, 'could not be saved, no more saving on this page', e); return }
    }
  }
  const inTurn = job => { queue = queue.then(job); return queue }
  async function erase(v, name) {
    try {
      const place = await placeOf(v, name)
      await within(using('readwrite', s => s.delete(place), v.still))
    } catch (e) { say('could not be removed', e) }
  }

  function close() {
    turn += 1
    opened = soon = ready = null
    pending.clear()
    if (timer !== null) timers.clearTimeout(timer)
    timer = null
  }
  const clearAll = () => within(using('readwrite', s => s.clear()))

  return {
    warm() { void open() },
    async load(name) {
      const at = turn
      const v = await openSoon()
      if (!v) return null
      const place = await placeOf(v, name)
      let kept
      try { kept = await within(using('readonly', s => s.get(place), v.still)) } catch (e) { return stopReading(at, e) }
      if (!kept) return null
      try {
        return td.decode(await subtle.decrypt({ name: 'AES-GCM', iv: kept.iv, additionalData: te.encode(place) }, v.box, kept.data))
      } catch (e) {
        if (v.still()) say('could not be read back, starting over', e)
        await inTurn(() => erase(v, name))
        return null
      }
    },
    save(name, text) {
      const at = turn
      pending.set(name, text)
      timer ??= timers.setTimeout(() => { timer = null; void open().then(() => inTurn(() => flush(at))) }, saveWaitMs)
    },
    async drop(name) {
      pending.delete(name)
      const v = await open()
      if (v) await inTurn(() => erase(v, name))
    },
    close,
    async wipe() {
      close()
      if (!idb || !subtle) return
      try { await clearAll().catch(clearAll) } catch (e) { say('could not be cleared', e) }
    },
  }
}
