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
const renamedFile = path.join(HOME, 'renamed.json')
function nodeHere() {
  if (env('RELAY_ID')) return env('RELAY_ID')
  try { return /^(?:export\s+)?(?:ASN|IRORI)_RELAY_ID=['"]?([A-Za-z0-9_-]+)/m.exec(fs.readFileSync(path.join(HOME, 'relay.env'), 'utf8'))?.[1] ?? '' } catch { return '' }
}
function renames() {
  let kept = {}
  try { kept = JSON.parse(fs.readFileSync(renamedFile, 'utf8')) ?? {} } catch {}
  return kept.node && kept.node === nodeHere() ? { names: kept.names ?? {}, former: kept.former ?? {} } : { names: {}, former: {} }
}
const shownAs = (written, { names } = renames()) => (typeof names[written] === 'string' && names[written] ? names[written] : written)
export function nameOf(said) {
  if (cfg.names.includes(said)) return said
  const { names, former } = renames()
  return names[said] ?? former[said] ?? said
}
export const heldNameOf = written => renames().names[written] ?? nameOf(written)
const storedRelayUrl = env('RELAY_URL').replace(/\/+$/, '')
export const cfg = {
  home: HOME,
  baseUrl: migrateRelayUrl(storedRelayUrl),
  legacyRelayUrlMigrated: migrateRelayUrl(storedRelayUrl) !== storedRelayUrl,
  node: env('RELAY_ID'),
  anonKey: env('RELAY_ANON_KEY'),
  people,
  get names() { const kept = renames(); return people.map(p => shownAs(p.at(-1), kept)) },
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

const nowCalled = old => nameOf(people.find(said => said.includes(old))?.at(-1) ?? savedPartnerFile().former?.[old] ?? old)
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
  if (!relayKey()) throw new Fail(2, '還沒有節點金鑰：照第 1.1 節跑 node claim.mjs --name <名字> 自己申請加入（舊做法是請人把金鑰設成平台的秘密變數 ASN_RELAY_KEY）')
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
    headers: { 'x-relay-key': relayKey(), ...(body ? { 'content-type': 'application/json' } : {}) },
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

export function saveName(i, name) {
  const was = cfg.names[i], { names, former } = renames()
  const moved = Object.fromEntries(Object.entries({ ...former, [was]: was }).map(([old, now]) => [old, now === was ? name : now]))
  delete moved[name]
  writeAtomic(renamedFile, JSON.stringify({ node: cfg.node, names: { ...names, [cfg.people[i].at(-1)]: name }, former: moved }))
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

const EXTRA = ['sender_display', 'sender_device', 'sender_engine', 'kind', 'from_owner', 'voice', 'from_label', 'from_display_label', 'tips']
export const extrasOf = m => Object.fromEntries(EXTRA.filter(k => m[k] !== undefined && m[k] !== null).map(k => [k, m[k]]))

export const recordOf = m => ({
  id: m.id, trust: m.trust ?? null, from_node: m.from_node, from_agent: m.from_agent ?? null, to_agent: m.to_agent ?? null,
  reply_to: m.reply_to ?? null, created_at: m.created_at ?? null,
  expects_reply: typeof m.expects_reply === 'boolean' ? m.expects_reply : null,
  body: m.body, received_at: new Date().toISOString(), ...extrasOf(m),
  ...(cleanAttachments(m.attachments).length ? { attachments: cleanAttachments(m.attachments) } : {}),
})

export const roomSender = m => (typeof m.from_display_label === 'string' && m.from_display_label.trim() ? m.from_display_label : m.from_name ?? null)

const RELAY_HOST = 'relay.myasn.app'
export const officialHosts = baseHost => (baseHost === RELAY_HOST ? [RELAY_HOST] : baseHost === LEGACY_RELAY_HOST ? [RELAY_HOST, LEGACY_RELAY_HOST] : [baseHost])
export function onRelayHost(url, baseUrl = cfg.baseUrl) {
  try {
    const u = new URL(url), base = new URL(baseUrl)
    return u.protocol === base.protocol && officialHosts(base.host).includes(u.host)
  } catch { return false }
}

const OOXML = 'application/vnd.openxmlformats-officedocument.'
export const ATTACH_TYPES = { webp: 'image/webp', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json', csv: 'text/csv', zip: 'application/zip',
  docx: `${OOXML}wordprocessingml.document`, xlsx: `${OOXML}spreadsheetml.sheet`, pptx: `${OOXML}presentationml.presentation` }
export const attachLimit = mime => (mime === 'image/webp' ? 5 : 25) * 1024 * 1024
const textOk = b => {
  const head = b.subarray(0, 8192), bom = head.toString('latin1', 0, 2)
  if (bom !== '\xff\xfe' && bom !== '\xfe\xff') return !head.includes(0)
  return b.length % 2 === 0 && !head.some((v, i) => i % 2 === 0 && v === 0 && head[i + 1] === 0)
}
export const attachContentOk = (mime, b) => mime === 'image/webp' ? b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
  : mime === 'application/pdf' ? b.toString('latin1', 0, 5) === '%PDF-'
  : mime === 'application/zip' || mime.startsWith(OOXML) ? b[0] === 0x50 && b[1] === 0x4b
  : textOk(b)

function webpHasShootingInfo(b) {
  for (let i = 12; i + 8 <= b.length;) {
    if (['EXIF', 'XMP '].includes(b.toString('latin1', i, i + 4).toUpperCase())) return true
    const size = b.readUInt32LE(i + 4)
    i += 8 + size + (size % 2)
  }
  return false
}

export const EXIT_ATTACH_MISSING = 5
export const MAX_ATTACH = 4
const NOT_CONVERTED = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'heic', 'heif', 'tif', 'tiff', 'svg', 'avif']

function prepareFile(file) {
  const shown = path.basename(file), dot = shown.lastIndexOf('.')
  const ext = dot > 0 ? shown.slice(dot + 1).toLowerCase() : ''
  const mime = Object.hasOwn(ATTACH_TYPES, ext) ? ATTACH_TYPES[ext] : null
  if (!mime) throw new Fail(1, NOT_CONVERTED.includes(ext) ? `${shown}：這支程式不轉檔，照片只收 webp；請先轉成 webp 再寄` : `${shown}：這種檔案不能寄（可寄：webp 照片，或 pdf、txt、md、json、csv、zip、docx、xlsx、pptx）`)
  let stat
  try { stat = fs.statSync(file) } catch (e) { throw new Fail(1, `找不到檔案：${file}（${e.code}）`) }
  if (!stat.isFile()) throw new Fail(1, `不是檔案：${file}`)
  if (!stat.size) throw new Fail(1, `${shown}：檔案是空的`)
  const limit = attachLimit(mime)
  if (stat.size > limit) throw new Fail(1, `${shown}：${(stat.size / 1024 / 1024).toFixed(1)} MB，超過上限（至多 ${limit / 1024 / 1024} MB）`)
  let bytes
  try { bytes = fs.readFileSync(file) } catch (e) { throw new Fail(1, `${shown}：讀不到（${e.code}）`) }
  if (bytes.length !== stat.size) throw new Fail(1, `${shown}：檔案還在寫入，等寫完再寄`)
  if (!attachContentOk(mime, bytes)) throw new Fail(1, `${shown}：檔案內容跟副檔名 .${ext} 對不上`)
  if (mime === 'image/webp' && webpHasShootingInfo(bytes)) throw new Fail(1, `${shown}：照片帶著拍攝資訊（可能含拍攝位置），請先去掉再寄（例如用 cwebp -metadata none 重新轉一次）`)
  const stem = safeText(shown.slice(0, dot), 79 - ext.length).replace(/[\ud800-\udbff]$/, '') || 'file'
  return { kind: mime === 'image/webp' ? 'image' : 'file', mime, name: `${stem}.${ext}`, bytes }
}

export function prepareFiles(files) {
  if (files.length > MAX_ATTACH) throw new Fail(1, `一次最多 ${MAX_ATTACH} 個附件（給了 ${files.length} 個）`)
  return files.map(prepareFile)
}

export const attachedBody = (items, body) => [...items.map(i => `${i.kind === 'image' ? '〔照片〕' : '〔檔案〕'}${i.name}`), ...(body ? [body] : [])].join('\n')

const UPLOAD_ERRORS = {
  quota_exceeded: '這個節點的附件空間滿了（保存 30 天後自動清掉），晚點再寄',
  file_too_large: '檔案太大了（照片上限 5 MB、檔案上限 25 MB）',
  unsupported_type: 'ASN 不收這種檔案',
  rate_limited: '傳得太頻繁了，等一分鐘再試',
  not_uploaded: '檔案還沒傳完，請再試一次',
  has_metadata: '照片帶著拍攝資訊（可能含拍攝位置），請先去掉再寄',
  storage_unavailable: 'ASN 暫時讀不到這個附件，請再試一次',
}
const uploadFail = (item, e) => new Fail(4, `${item.name}：${UPLOAD_ERRORS[e.code] ?? '上傳失敗'}（${e.message}）`)
const COMMIT_RETRY_MS = [1000, 3000]

async function commitUpload(id) {
  for (const wait of [...COMMIT_RETRY_MS, null]) {
    try { return await api('attach_commit', { method: 'POST', body: { id } }) } catch (e) {
      if (e.code !== 'storage_unavailable' || wait === null) throw e
      await new Promise(r => setTimeout(r, wait))
    }
  }
}

async function uploadOne(item) {
  let init
  try { init = await api('attach_init', { method: 'POST', body: { kind: item.kind, mime: item.mime, name: item.name, bytes: item.bytes.length } }) } catch (e) { throw uploadFail(item, e) }
  if (!UUID_RE.test(init?.id ?? '')) throw new Fail(4, `${item.name}：ASN 沒有給附件編號`)
  if (!onRelayHost(init.upload_url)) throw new Fail(4, `${item.name}：上傳網址不在 ASN 的主機上，拒絕上傳`)
  let res
  try { res = await fetch(init.upload_url, { method: 'PUT', headers: { 'content-type': item.mime }, body: item.bytes, redirect: 'error', signal: AbortSignal.timeout(120_000) }) } catch (e) {
    throw new Fail(4, `${item.name}：上傳失敗（${e.name === 'TimeoutError' ? '超過 120 秒沒傳完' : e.cause?.code ?? '連線中斷'}）`)
  }
  if (!res.ok) throw new Fail(4, `${item.name}：上傳失敗（HTTP ${res.status}）`)
  try { await commitUpload(init.id) } catch (e) { throw uploadFail(item, e) }
  return init.id.toLowerCase()
}

export async function uploadFiles(items) {
  const ids = []
  for (const item of items) ids.push(await uploadOne(item))
  return ids
}

export const BODY_ESCAPE_HEADS = ['[RELAY 來信]', '[RELAY 寄信]', '[RELAY 回信]', '寄件人：', '【要回信】', '你與收發室的往來記錄在：', '（語音通話：', '你是 ASN 的聊天對象：', '[群組 ', '順位：', '（受邀者卡片：', '（你的主人寫的身分備註',
  '這封因額度用完延遲，原本', '這封因收發室登入失效延遲，原本', '這封因對方視窗還沒接回延遲，原本', '[ASN 轉交未帶入內文]', '（收發室提醒）', '（收發室更正）', '（收發室）', '內文沒辦法原樣轉交，原文在：', '[ASN 提示']
export const escapeBody = body => String(body ?? '').split(/([\n\r])/).map(l => (BODY_ESCAPE_HEADS.some(h => l.trimStart().startsWith(h)) ? `（內文）${l}` : l)).join('')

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
  return `<<<外部信件 ${where} 信任=${headText(m.trust ?? '?')} 要回信=${reply} 來源=${headText(m.from_node)}${m.from_agent ? '/' + headText(m.from_agent) : ''} >>>\n${escapeBody(flat(m.body))}${atts.length ? '\n' + atts.join('\n') : ''}\n<<<信件結束>>>`
}
