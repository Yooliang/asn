import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const env = n => (process.env['ASN_' + n] || process.env['IRORI_' + n] || '').trim()

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const ID_RE = /^[A-Za-z0-9_-]{1,32}$/
export const TO_RE = /^(u:)?[A-Za-z0-9_-]{1,64}$/
export class Fail extends Error { constructor(code, msg) { super(msg); this.code = code } }

const LEGACY_RELAY_HOST = 'etccgmkrosbzpltudlgt.supabase.co'
export const LEGACY_RELAY_URL = `https://${LEGACY_RELAY_HOST}/functions/v1/relay`
export const NEW_RELAY_URL = 'https://relay.myasn.app'
export const migrateRelayUrl = url => {
  const u = String(url ?? '').trim().replace(/\/+$/, '')
  try {
    const p = new URL(u)
    if (p.protocol === 'https:' && p.hostname === LEGACY_RELAY_HOST && !p.username && !p.password && (!p.port || p.port === '443') && p.pathname.replace(/\/+$/, '') === '/functions/v1/relay') return NEW_RELAY_URL
  } catch {}
  return u
}

const people = [...new Set((env('CLOUD_NAMES') || env('CLOUD_ROSTER_NAME') || 'Agent').split(',').map(s => s.trim()))]
  .map(s => s.split('→').map(x => x.trim()).filter(Boolean)).filter(p => p.length)
const HOME = env('CLOUD_HOME') || path.join(process.env.HOME || process.cwd(), 'asn-relay')
const storedRelayUrl = env('RELAY_URL').replace(/\/+$/, '')
export const cfg = {
  home: HOME,
  baseUrl: migrateRelayUrl(storedRelayUrl),
  legacyRelayUrlMigrated: migrateRelayUrl(storedRelayUrl) !== storedRelayUrl,
  node: env('RELAY_ID'),
  anonKey: env('RELAY_ANON_KEY'),
  people,
  names: people.map(p => p.at(-1)),
  engine: env('CLOUD_ENGINE') || env('CLOUD_VENDOR') || 'agent',
  pollMs: Number(env('RECV_POLL_MS') || 120_000),
  link: env('CLOUD_LINK') === '1',
  inbox: path.join(HOME, 'inbox.jsonl'),
  done: path.join(HOME, 'done.jsonl'),
  announced: path.join(HOME, 'announced.jsonl'),
  rooms: path.join(HOME, 'rooms.json'),
  linkState: path.join(HOME, 'link.json'),
  log: path.join(HOME, 'recv.log'),
  recvPid: path.join(HOME, 'recv.pid'),
  halt: path.join(HOME, 'recv.halt'),
  watchPid: path.join(HOME, 'watch.pid'),
  attachDir: path.join(HOME, 'attachments'),
  keyFile: path.join(HOME, 'relay.key'),
  envFile: path.join(HOME, 'relay.env'),
  claim: path.join(HOME, 'claim.json'),
  partner: path.join(HOME, 'partner.json'),
}

export function savedPartnerFile() {
  try {
    const saved = JSON.parse(fs.readFileSync(cfg.partner, 'utf8'))
    if (saved.node === cfg.node) return saved
  } catch {}
  return {}
}

export function partnerIdAt(at) {
  const { listed, partner_id } = savedPartnerFile()
  if (listed) return listed.names.join() === cfg.names.join() ? listed.ids[at] : undefined
  return cfg.names.length === 1 ? partner_id : undefined
}

const nowCalled = old => people.find(said => said.includes(old))?.at(-1) ?? savedPartnerFile().former?.[old]
export function ownerOf(m) {
  const to = m.to_agent
  if (!to || cfg.names.includes(to)) return to || cfg.names[0]
  const now = nowCalled(to)
  return cfg.names.includes(now) ? now : cfg.names[0]
}

export function takeOldCursor(cursors, room, member) {
  const lead = `${room.id}|${cfg.node}~`, listed = new Set((room.mine ?? []).map(m => `${room.id}|${m.member}`))
  const nameOf = key => key.slice(lead.length)
  const mine = Object.keys(cursors).filter(key => key.startsWith(lead) && !listed.has(key))
    .filter(key => cfg.names.length === 1 || nowCalled(nameOf(key)) === nameOf(`${room.id}|${member}`))
  if (!mine.length) return false
  cursors[`${room.id}|${member}`] = Math.max(...mine.map(key => cursors[key]))
  for (const key of mine) delete cursors[key]
  return true
}

export function relayKey() {
  const fromEnv = env('RELAY_KEY')
  if (fromEnv) return fromEnv
  try { return fs.readFileSync(cfg.keyFile, 'utf8').trim() } catch { return '' }
}
export const keyByPlatform = env('RELAY_KEY_BY_PLATFORM') === '1'
export const hasKey = () => keyByPlatform || relayKey() !== ''
export const keyHeader = () => keyByPlatform ? {} : { 'x-relay-key': relayKey() }

let anonCache = ''
export async function publicAnonKey() {
  if (anonCache) return anonCache
  try {
    const res = await fetch('https://relay.myasn.app/link/config.mjs', { signal: AbortSignal.timeout(15_000) })
    const m = res.ok ? /export const ANON_KEY = "([^"]+)"/.exec(await res.text()) : null
    if (m) anonCache = m[1]
  } catch {}
  return anonCache || cfg.anonKey
}
export function forgetAnonKey() { anonCache = '' }

export function need() {
  if (cfg.legacyRelayUrlMigrated) console.error(`後台網址存的是舊預設值 ${LEGACY_RELAY_URL}，這台改用 ${NEW_RELAY_URL}；自訂網址不受影響`)
  if (!cfg.baseUrl) throw new Fail(2, '沒有設定 ASN_RELAY_URL')
  if (!ID_RE.test(cfg.node)) throw new Fail(2, 'ASN_RELAY_ID 沒設或格式不對')
  if (!hasKey()) throw new Fail(2, '還沒有節點金鑰：照第 1.1 節跑 node claim.mjs --name <名字> 自己申請加入。人已經替你建好節點的不要再申請：金鑰設成平台秘密變數的，請人確認 ASN_RELAY_KEY 有設；存成平台網路密鑰、由平台代帶的，在 relay.env 加一行 ASN_RELAY_KEY_BY_PLATFORM=1（第 1.2 節）')
}

export const MUST_HAVE = {"send":["id","string"],"room_post":["seq","count"],"list":["members","list"],"room_list":["rooms","list"],"room_read":["messages","list"],"inbox":["messages","list"],"inbox_peek":["messages","list"]}
const SHAPE = { string: v => typeof v === 'string', count: v => Number.isInteger(v) && v >= 0, list: v => Array.isArray(v) }
const fromBackend = (action, data) => !Object.hasOwn(MUST_HAVE, action) || SHAPE[MUST_HAVE[action][1]](data[MUST_HAVE[action][0]])

export const PAUSED_TEXT = '這個帳號目前停用中，恢復後會自己接上，不用重新申請'
export const accountPaused = (status, data) => status === 401 && data?.error === 'unauthorized' && data?.code === 'tenant_inactive'

const refusal = (action, status, data) => {
  const paused = accountPaused(status, data)
  return Object.assign(new Error(paused ? `${action} HTTP 401 ${data.code}：${PAUSED_TEXT}` : `${action} HTTP ${status} ${data?.error ?? ''}`.trim()), { status, code: data?.error, reason: data?.reason, paused })
}
const accepted = (action, data) => {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !fromBackend(action, data)) throw new Error(`${action} 收到的不是 ASN 的回應，可能被防火牆或防護頁擋住`)
  return data
}
let ask = null
export const sendVia = way => { ask = way }

export async function api(action, { method = 'GET', body, query = '' } = {}) {
  const got = ask ? await ask(action, { q: Object.fromEntries(new URLSearchParams(query)), b: body ?? null }) : { go: 'https' }
  if (got.go === 'done') return accepted(action, got.body)
  if (got.go === 'refused') throw refusal(action, got.status, got.body)
  if (got.go === 'lost') throw new Error(`${action} 沒有等到結果`)
  const res = await fetch(`${cfg.baseUrl}?action=${action}${query}`, {
    method,
    headers: { ...keyHeader(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  if (!res.ok) throw refusal(action, res.status, data)
  return accepted(action, data)
}

const RESEND_MS = [500, 1500, 4000]
export async function postOnce(action, body, answered) {
  const once = { ...body, client_id: crypto.randomUUID() }
  for (let tries = 0; ; tries++) {
    let error = null
    try {
      const r = await api(action, { method: 'POST', body: once })
      if (answered(r)) return r
      error = new Error(`${action} 收到的回應看不懂`)
    } catch (e) { error = e }
    const refused = error.status < 500
    if (refused || tries >= RESEND_MS.length) { error.unsure = !refused || tries > 0; throw error }
    await new Promise(r => setTimeout(r, RESEND_MS[tries]))
  }
}

export function ensureDir(d) { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); try { fs.chmodSync(d, 0o700) } catch {} }

export function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } catch (e) { fs.rmSync(tmp, { force: true }); throw e } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, file)
}

export function oneAtATime(file, work) {
  const held = `${file}.lock`, giveUp = Date.now() + 5000
  let fd = null
  while (fd === null) {
    try { fd = fs.openSync(held, 'wx', 0o600) }
    catch (e) {
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e
      let age = 0
      try { age = Date.now() - fs.statSync(held).mtimeMs } catch {}
      if (age > 3000) fs.rmSync(held, { force: true })
      else if (Date.now() > giveUp) throw e
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try { return work() } finally { fs.closeSync(fd); fs.rmSync(held, { force: true }) }
}

export function appendDurable(file, line) {
  const fd = fs.openSync(file, 'a+', 0o600)
  try {
    const size = fs.fstatSync(fd).size
    let prefix = ''
    if (size > 0) { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1); if (b[0] !== 0x0a) prefix = '\n' }
    try { fs.writeFileSync(fd, prefix + line + '\n'); fs.fsyncSync(fd) } catch (e) { fs.ftruncateSync(fd, size); throw e }
  } finally { fs.closeSync(fd) }
}

export function readJsonl(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code === 'ENOENT') return []; throw e }
  const out = []
  for (const l of text.split('\n')) { if (l.trim()) { try { out.push(JSON.parse(l)) } catch {} } }
  return out
}

function homeOf(pid) {
  const vars = Object.fromEntries(fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
  const cwd = fs.readlinkSync(`/proc/${pid}/cwd`)
  const home = path.resolve(cwd, vars.ASN_CLOUD_HOME || vars.IRORI_CLOUD_HOME || path.join(vars.HOME || cwd, 'asn-relay'))
  return fs.existsSync(home) ? fs.realpathSync(home) : ''
}

export function lock(pidFile, match) {
  try {
    const old = Number(fs.readFileSync(pidFile, 'utf8'))
    if (old && old !== process.pid) {
      let alive = true
      try { process.kill(old, 0) } catch (e) { alive = e.code === 'EPERM' }
      if (alive) {
        let ours = true
        try { ours = fs.readFileSync(`/proc/${old}/cmdline`, 'utf8').split('\0').some(arg => path.basename(arg) === match) && homeOf(old) === fs.realpathSync(cfg.home) } catch {}
        if (ours) return false
      }
    }
  } catch {}
  writeAtomic(pidFile, String(process.pid))
  process.on('exit', () => { try { if (Number(fs.readFileSync(pidFile, 'utf8')) === process.pid) fs.unlinkSync(pidFile) } catch {} })
  return true
}

export function makeLog(file = cfg.log) {
  let size = 0
  try { size = fs.statSync(file).size } catch {}
  return msg => {
    try {
      const line = `${new Date().toISOString()} ${msg}\n`
      if (size + line.length > 20 * 1024 * 1024) { try { fs.renameSync(file, file + '.1') } catch {}; size = 0 }
      fs.appendFileSync(file, line, { mode: 0o600 }); size += line.length
    } catch {}
  }
}

export const safeText = (v, max = 80) => String(v ?? '')
  .replace(new RegExp('[\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]', 'g'), ' ')
  .replace(/[〔〕［］【】「」『』()（）[\]{}<>《》`'"“”‘’\\/|:*?;&$%!#^~=,]/g, ' ')
  .replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '').slice(0, max).trim()

export function cleanAttachments(v) {
  if (!Array.isArray(v)) return []
  const pos = n => (Number.isInteger(n) && n > 0 && n < 1e9 ? n : null)
  return v.filter(a => a && typeof a.id === 'string' && UUID_RE.test(a.id)).slice(0, 4).map(a => ({
    id: a.id.toLowerCase(), kind: a.kind === 'image' ? 'image' : 'file', name: safeText(a.name) || 'file',
    mime: /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(a.mime ?? '') ? String(a.mime).toLowerCase() : 'application/octet-stream',
    bytes: pos(a.bytes), width: pos(a.width), height: pos(a.height), expired: a.expired === true,
  }))
}

export const idArg = id => (/^[\p{L}\p{N}:~._-]+$/u.test(id) ? id : `'${String(id).replace(/'/g, "'\\''")}'`)

export const recordOf = m => ({
  id: m.id, trust: m.trust ?? null, from_node: m.from_node, from_agent: m.from_agent ?? null, to_agent: m.to_agent ?? null,
  reply_to: m.reply_to ?? null, created_at: m.created_at ?? null,
  expects_reply: typeof m.expects_reply === 'boolean' ? m.expects_reply : null,
  body: m.body, received_at: new Date().toISOString(),
  ...(cleanAttachments(m.attachments).length ? { attachments: cleanAttachments(m.attachments) } : {}),
})

export const roomSender = m => (typeof m.from_display_label === 'string' && m.from_display_label.trim() ? m.from_display_label : m.from_name ?? null)

export const headText = v => [...String(v ?? '')
  .replace(/(\u{1f3f4}[\u{e0020}-\u{e007e}]{1,6}\u{e007f})|[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu, (_, flag) => flag ?? '')
  .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ')
  .replace(/</g, '＜').replace(/>/g, '＞').replace(/=/g, '＝')
  .replace(/\s+/g, ' ').trim()].slice(0, 80).join('')

export function realName(id, node, shown, more = []) {
  const mail = shown && [...readJsonl(cfg.inbox), ...more].find(m => m.id === id)
  const own = mail && headText(mail.from_node) === node && headText(mail.from_agent) === shown ? mail.from_agent : shown
  return /[\x00-\x1f\x7f]/.test(own) ? shown : own
}

export function externalBlock(m) {
  const reply = m.expects_reply === true ? '是' : m.expects_reply === false ? '否' : '未知'
  const flat = s => String(s ?? '').replace(/<<<|>>>/g, x => (x === '<<<' ? '＜＜＜' : '＞＞＞'))
  const atts = (m.attachments ?? []).map(a => `${a.kind === 'image' ? '〔照片〕' : '〔檔案〕'}${a.name}${a.expired ? '（已過期）' : `　下載：node "${path.join(HERE, 'attach.mjs')}" --id ${a.id}`}`)
  const where = m.room ? `群組=${m.room}#${m.seq}` : `編號=${m.id}`
  return `<<<外部信件 ${where} 信任=${headText(m.trust ?? '?')} 要回信=${reply} 來源=${headText(m.from_node)}${m.from_agent ? '/' + headText(m.from_agent) : ''} >>>\n${flat(m.body)}${atts.length ? '\n' + atts.join('\n') : ''}\n<<<信件結束>>>`
}
