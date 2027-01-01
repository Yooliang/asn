import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession, WEB_DEVICE_KEY, WEB_DEVICE_PATTERN } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_BACKEND_COMMANDS, WEB_SUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { WEB_GROUP_ACTIONS } from '../../ui/lib/web/web-requests.mjs'
import { createPresence, PRESENCE_MS } from '../../ui/lib/web/web-presence.mjs'
import { BELL_DOWN_ACTION, BELL_JOIN_WAIT_MS, BELL_MAX_FAILURES, BELL_RETRY_BASE_MS, BELL_RETRY_MAX_MS, bellRetryDelay, classify, createBell, joinFrame } from '../../ui/lib/web/web-bell.mjs'
import { createWebServices } from '../../ui/lib/web/web-services.mjs'
import { createSiteReleases, parseReleases } from '../../ui/lib/web/web-site.mjs'
import { bytesBase64, sameHost } from '../../ui/lib/web/web-attach.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const TOKEN = 'header.payload.secret-signature'
const NODE = 'n_abc123'
const UUID1 = '11111111-1111-4111-8111-111111111111'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise(res => setTimeout(res, 2)); return cond() }
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3])

const REAL = { send: { id: 'm1' }, room_post: { seq: 1 }, list: { members: [] }, room_list: { rooms: [] }, inbox: { messages: [] }, inbox_peek: { messages: [] } }

function rig({ replies = {}, logs = [] } = {}) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url)
    calls.push({ url, action: u.searchParams.get('action'), query: Object.fromEntries(u.searchParams), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body, keepalive: init.keepalive === true })
    const r = replies[u.searchParams.get('action')] ?? { json: REAL[u.searchParams.get('action')] }
    const status = r.status ?? 200
    return { ok: status < 400, status, headers: { get: () => r.mime ?? 'application/json' }, json: async () => r.json ?? {}, text: async () => JSON.stringify(r.json ?? {}), arrayBuffer: async () => (r.bytes ?? new Uint8Array([1, 2])).buffer }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken(TOKEN)
  const backend = createBackend({ base: BASE, session, fetchFn, log: (...a) => logs.push(a.join(' ')) })
  const host = createWebHost({ storage: memory(), backend, base: BASE, fetchFn, releases: async () => ['releases'] })
  return { calls, session, backend, host, logs, fetchFn }
}

const ROWS = [
  ['relay_list', {}, 'list', 'GET'],
  ['relay_inbox', {}, 'inbox', 'GET'],
  ['relay_ack', { ids: [UUID1] }, 'ack', 'POST'],
  ['relay_send', { payload: { to_node: NODE, body: '你好', expects_reply: true } }, 'send', 'POST'],
  ['relay_chat_history', { node: NODE, agent: null, partnerId: null, before: null, limit: 20 }, 'chat_history', 'POST'],
  ['relay_sent_status', { ids: [UUID1] }, 'sent_status', 'POST'],
  ['relay_read_sync', { body: { marks: [{ key: 'chat:abc', at: 5 }] } }, 'read_sync', 'POST'],
  ['relay_avatar', { node: NODE }, 'avatar', 'GET'],
  ['relay_partner_avatar', { partner: 'p_0123456789abcdef0123' }, 'partner_avatar', 'GET'],
  ['partner_doing_watch', { node: NODE, partnerId: 'p_0123456789abcdef0123', fresh: true }, 'doing_watch', 'POST'],
  ['relay_rooms', {}, 'room_list', 'GET'],
  ['relay_room_read', { room: 'r1', agent: null, since: 0, limit: 10, mark: false }, 'room_read', 'GET'],
  ['relay_room_post', { body: { room: 'r1', body: '嗨' } }, 'room_post', 'POST'],
  ['auth_device_prefs_get', {}, 'account_device_prefs', 'POST'],
  ['auth_device_prefs_set', { prefs: { order: [] } }, 'account_device_prefs', 'POST'],
  ['auth_chat_pins_get', {}, 'account_chat_pins', 'POST'],
  ['auth_chat_pins_set', { pins: { pins: [], unpinned: [], rev: 1 } }, 'account_chat_pins', 'POST'],
  ['auth_projects_get', { have: null }, 'account_projects', 'POST'],
  ['auth_projects_set', { projects: { projects: [], removed: [], members: [], rev: 1 } }, 'account_projects', 'POST'],
  ['tts_voices', {}, 'tts_voices', 'GET'],
  ['relay_device_web_sessions', {}, 'web_sessions_list', 'GET'],
  ['auth_other_account_auto_get', {}, 'account_settings', 'POST'],
  ['auth_web_idle_get', {}, 'account_settings', 'POST'],
  ['auth_account_security_get', {}, 'account_settings', 'POST'],
  ['auth_account_info', {}, 'account_name', 'POST'],
  ['auth_account_name_set', { name: '小明' }, 'account_name', 'POST'],
  ['relay_device_web_logout', { node: NODE }, 'web_logout_node', 'POST'],
  ['relay_device_web_logout_all', {}, 'web_logout_all', 'POST'],
  ['relay_device_web_pin_set', {}, 'web_pin_set', 'POST'],
  ['relay_group', { action: 'group_create', body: { name: 'x', ai: [] } }, 'group_create', 'POST'],
  ['tts_speak', { text: '你好' }, 'tts', 'POST'],
  ['relay_attachment_fetch', { id: UUID1 }, 'attach_url', 'GET'],
  ['android_launchers', {}, 'launchers', 'POST'],
  ['android_launch', { body: { node: NODE, profile: 'claude', name: '夥伴-1', cwd: 'D:\\Work' } }, 'launch', 'POST'],
  ['android_launch_cancel', { id: UUID1 }, 'launch_cancel', 'POST'],
  ['android_partner_op', { body: { node: NODE, partner_id: 'p_0123456789abcdef0123', op: 'close' } }, 'partner_op', 'POST'],
  ['android_partner_ops', { ids: [UUID1] }, 'partner_ops', 'POST'],
  ['android_partner_archive', { body: { node: NODE, partner_id: 'p_0123456789abcdef0123', archived: true } }, 'partner_archive', 'POST'],
  ['android_partner_usage_since', { body: { node: NODE, partner_id: 'p_0123456789abcdef0123' } }, 'partner_usage_since', 'POST'],
  ['android_partner_note', { partnerId: 'p_0123456789abcdef0123' }, 'partner_note', 'GET'],
  ['android_acct_list', { node: NODE }, 'acct_list', 'POST'],
  ['android_acct_switch', { node: NODE, email: 'a@b.c' }, 'acct_switch', 'POST'],
  ['android_acct_status', { ids: [UUID1] }, 'acct_switch_status', 'POST'],
  ['android_acct_cancel', { id: UUID1 }, 'acct_switch_cancel', 'POST'],
]

test('#4394 指令對照表：每個「對到後台」的指令打對動作名與方法，一律帶登入與瀏覽器代號、不帶節點金鑰', async () => {
  const names = new Set(ROWS.map(r => r[0]))
  for (const c of Object.keys(WEB_BACKEND_COMMANDS)) assert.ok(names.has(c), `${c} 沒列進對照`)
  for (const [cmd, args, action, method] of ROWS) {
    const r = rig({ replies: { attach_url: { json: { url: `${BASE}/file`, mime: 'image/webp', bytes: WEBP.length, name: 'a.webp' } }, tts: { mime: 'audio/mpeg' } } })
    r.host.invoke(cmd, args).catch(() => {})
    await until(() => r.calls.length > 0)
    const call = r.calls[0]
    assert.ok(call, `${cmd} 沒打後台`)
    assert.deepEqual([call.action, call.method], [action, method], cmd)
    const lower = Object.fromEntries(Object.entries(call.headers).map(([k, v]) => [k.toLowerCase(), v]))
    assert.equal(lower['x-asn-user'], `Bearer ${TOKEN}`, cmd)
    assert.match(lower['x-asn-web'], WEB_DEVICE_PATTERN, cmd)
    assert.ok(!('x-relay-key' in lower) && !('authorization' in lower), cmd)
    assert.ok(call.url.startsWith(`${BASE}?action=`), cmd)
  }
})

test('#4394 寄信帶本人標記與去重編號、不帶寄件視窗名；內文與格式不對在打後台之前就擋下', async () => {
  const r = rig()
  await r.host.invoke('relay_send', { payload: { to_node: NODE, to_agent: '小明', body: '你好  ', expects_reply: false, person: true, from_agent: '偽造' } })
  const b = JSON.parse(r.calls[0].body)
  assert.deepEqual([b.to_node, b.to_agent, b.body, b.expects_reply, b.as_person, 'from_agent' in b], [NODE, '小明', '你好', false, true, false])
  assert.match(b.client_id, /^[0-9a-f-]{36}$/)
  const again = '11111111-2222-4333-8444-555555555555'
  for (const client_id of [again, 'abc']) await r.host.invoke('relay_send', { payload: { to_node: NODE, body: 'x', expects_reply: true, client_id } })
  const ids = r.calls.splice(1).map(c => JSON.parse(c.body).client_id)
  assert.equal(ids[0], again, '重送沿用同一個編號')
  assert.match(ids[1], /^[0-9a-f-]{36}$/)
  for (const payload of [{ to_node: '壞 節點', body: 'x', expects_reply: true }, { to_node: NODE, body: '  ', expects_reply: true }, { to_node: NODE, body: 'x' }, { to_node: NODE, body: 'a'.repeat(20001), expects_reply: true }]) {
    await assert.rejects(() => r.host.invoke('relay_send', { payload }))
  }
  assert.equal(r.calls.length, 1)
})

test('#4406 轉發群組動作放後台 A、B、C 級的 group_*（丁版登入後直接做）：D 級與沒聽過的名字不打後台、回不支援；清單與後台分級、放行清單都對得上（#6737）', async () => {
  const ts = fs.readFileSync(fileURLToPath(new URL('../../../supabase/functions/_shared/web_session.ts', import.meta.url)), 'utf8')
  const level = k => new Set([...ts.slice(ts.indexOf(`  ${k}: [`), ts.indexOf('],', ts.indexOf(`  ${k}: [`))).matchAll(/"(group_[a-z_]+)"/g)].map(m => m[1]))
  const allowed = new Set([...level('A'), ...level('B'), ...level('C')])
  assert.deepEqual([...WEB_GROUP_ACTIONS].sort(), [...allowed].sort())
  const opened = ts.slice(ts.indexOf('export const WEB_ALLOWED_ACTIONS'), ts.indexOf(']);', ts.indexOf('export const WEB_ALLOWED_ACTIONS')))
  assert.deepEqual([...WEB_GROUP_ACTIONS].sort(), [...opened.matchAll(/"(group_[a-z_]+)"/g)].map(m => m[1]).sort())
  for (const action of ['group_confirm_decide', 'group_ai_add', 'group_allow_others', 'group_invite_create']) assert.ok(WEB_GROUP_ACTIONS.includes(action), action)
  const r = rig()
  for (const action of [...level('D')].filter(x => x.startsWith('group_')).concat(['group_upgrade', 'room_create', 'send'])) {
    await assert.rejects(() => r.host.invoke('relay_group', { action, body: {} }), e => e.message.includes('網頁版還沒有這個功能'), action)
  }
  assert.equal(r.calls.length, 0)
  for (const action of WEB_GROUP_ACTIONS) await r.host.invoke('relay_group', { action, body: {} })
  assert.deepEqual(r.calls.map(c => c.action), [...WEB_GROUP_ACTIONS])
})

test('#4394 沒登入就不打後台：回「尚未登入」並帶代號；登入憑證不進記錄與錯誤，後台回 401、403、429 各講白話', async () => {
  const r = rig()
  r.session.clearToken()
  await assert.rejects(() => r.host.invoke('relay_list'), e => e.code === 'auth:signed_out' && /尚未登入/.test(e.message))
  assert.equal(r.calls.length, 0)
  r.session.setToken(TOKEN)
  for (const [status, json, want] of [[401, { error: 'unauthorized' }, /尚未登入/], [403, { error: 'web_forbidden' }, /網頁版不能做這件事/], [429, { error: 'rate_limited' }, /太頻繁/], [500, { error: 'internal' }, /list HTTP 500 internal/]]) {
    const x = rig({ replies: { list: { status, json } } })
    await assert.rejects(() => x.host.invoke('relay_list'), e => want.test(e.message))
    assert.ok(!x.logs.join('\n').includes('secret-signature'))
  }
  const off = createBackend({ base: BASE, session: r.session, fetchFn: async () => { throw new TypeError('boom ' + TOKEN) }, log: (...a) => r.logs.push(a.join(' ')) })
  await assert.rejects(() => off.call('list'), e => /連線失敗/.test(e.message) && !e.message.includes('secret'))
  assert.ok(!r.logs.join('\n').includes('secret-signature'))
})

test('#4394 釘選寫入被後台限流時照電腦版回 rate_limited，不當錯誤', async () => {
  const r = rig({ replies: { account_chat_pins: { status: 429, json: { error: 'rate_limited' } } } })
  assert.deepEqual(await r.host.invoke('auth_chat_pins_set', { pins: { pins: [], unpinned: [], rev: 2 } }), { pins: null, stale: false, rate_limited: true })
})

test('#5966 專案寫入被限流或太大時各回一個記號，不當錯誤；讀取帶手上那份的時間、沒變就只回沒變', async () => {
  for (const [status, error, want] of [[429, 'rate_limited', { rate_limited: true, too_large: false }], [413, 'too_large', { rate_limited: false, too_large: true }]]) {
    const r = rig({ replies: { account_projects: { status, json: { error } } } })
    assert.deepEqual(await r.host.invoke('auth_projects_set', { projects: { projects: [], removed: [], members: [], rev: 2 } }), { projects: null, stale: false, ...want })
  }
  const r = rig({ replies: { account_projects: { json: { projects: null, owner: 'account-a', same: true } } } })
  assert.deepEqual(await r.host.invoke('auth_projects_get', { have: 55 }), { projects: null, owner: 'account-a', same: true })
  assert.deepEqual(JSON.parse(r.calls[0].body), { have: 55 })
})

test('#5966 讀釘選帶回是哪個帳號的', async () => {
  const r = rig({ replies: { account_chat_pins: { json: { pins: null, owner: 'account-a' } } } })
  assert.deepEqual(await r.host.invoke('auth_chat_pins_get', {}), { pins: null, owner: 'account-a' })
})

test('#4394 傳照片：先要上傳網址、傳上去、確認、再寄信；上傳網址不在後台主機就取消；大小與內容不對不打後台', async () => {
  const r = rig({ replies: { attach_init: { json: { id: UUID1, upload_url: `${BASE}/up` } }, send: { json: { id: 'm1' } } } })
  const out = await r.host.invoke('relay_send_attachment', { payload: { to_node: NODE, kind: 'image', name: 'a.webp', data: bytesBase64(WEBP), caption: '看' } })
  assert.deepEqual(r.calls.map(c => `${c.method} ${c.action ?? new URL(c.url).pathname}`), ['POST attach_init', 'PUT null'.replace('null', '/up'), 'POST attach_commit', 'POST send'])
  assert.equal(r.calls[1].headers['content-type'], 'image/webp')
  const sent = JSON.parse(r.calls[3].body)
  assert.deepEqual([sent.attachment_ids, sent.expects_reply, sent.body], [[UUID1], true, '〔照片〕a.webp\n看'])
  assert.deepEqual([out.id, out.attachment_id], ['m1', UUID1])
  const evil = rig({ replies: { attach_init: { json: { id: UUID1, upload_url: 'https://evil.example.test/up' } } } })
  await assert.rejects(() => evil.host.invoke('relay_send_attachment', { payload: { to_node: NODE, data: bytesBase64(WEBP) } }), /不在 ASN 的主機/)
  assert.equal(evil.calls.length, 1)
  const none = rig()
  for (const payload of [{ to_node: NODE, data: bytesBase64(new Uint8Array([1, 2, 3])) }, { to_node: NODE, kind: 'file', name: 'a.exe', data: bytesBase64(WEBP) }, { to_node: NODE, data: '' }]) {
    await assert.rejects(() => none.host.invoke('relay_send_attachment', { payload }))
  }
  assert.equal(none.calls.length, 0)
  const room = rig({ replies: { attach_init: { json: { id: UUID1, upload_url: `${BASE}/up` } }, room_post: { json: { seq: 7, attachments_missing: [UUID1] } } } })
  const lost = await room.host.invoke('relay_send_attachment', { payload: { room: 'r1', name: 'a.webp', data: bytesBase64(WEBP) } })
  assert.deepEqual([lost.seq, lost.missing_note], [7, '訊息已送出，但 a.webp 沒附上，請再寄一次這個附件'])
})

test('#4394 看附件：換下載網址、只認後台主機與檔頭對得上的圖，回可直接顯示的資料網址；不能預覽的種類講白話', async () => {
  const r = rig({ replies: { attach_url: { json: { url: `${BASE}/f`, mime: 'image/webp', bytes: WEBP.length, name: 'a.webp' } } } })
  r.fetchFn.bind(null)
  const got = await createWebHost({ backend: r.backend, base: BASE, fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => WEBP.buffer }) }).invoke('relay_attachment_fetch', { id: UUID1 })
  assert.deepEqual([got.name, got.mime, got.data_url.startsWith('data:image/webp;base64,')], ['a.webp', 'image/webp', true])
  const pdf = rig({ replies: { attach_url: { json: { url: `${BASE}/f`, mime: 'application/pdf', name: 'a.pdf' } } } })
  await assert.rejects(() => createWebHost({ backend: pdf.backend, base: BASE, fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('%PDF-1').buffer }) }).invoke('relay_attachment_fetch', { id: UUID1 }), /請另存後開啟/)
  const gone = rig({ replies: { attach_url: { status: 410, json: { error: 'gone' } } } })
  await assert.rejects(() => gone.host.invoke('relay_attachment_fetch', { id: UUID1 }), /超過保存期限/)
  await assert.rejects(() => r.host.invoke('relay_attachment_fetch', { id: '不是編號' }))
})

test('#4394 看附件：下載網址換成別的主機就取消、不打下載', async () => {
  for (const url of ['https://evil.example.test/f', 'https://relay.example.test.evil.test/f', 'https://evil-relay.example.test/f', 'http://relay.example.test/f', 'https://relay.example.test:8443/f']) {
    const r = rig({ replies: { attach_url: { json: { url, mime: 'image/webp', bytes: WEBP.length, name: 'a.webp' } } } })
    let downloads = 0
    const host = createWebHost({ backend: r.backend, base: BASE, fetchFn: async () => { downloads += 1; return { ok: true, status: 200, arrayBuffer: async () => WEBP.buffer } } })
    await assert.rejects(() => host.invoke('relay_attachment_fetch', { id: UUID1 }), /不在 ASN 的主機/, url)
    assert.equal(downloads, 0, url)
  }
})

test('#4394 判斷是不是後台主機：只有協定、主機、埠都一樣才算，尾綴相同、不同埠、換協定、帶帳密都不算', () => {
  const yes = ['https://relay.example.test/f', 'https://relay.example.test/a/b?x=1']
  const no = ['https://evil-relay.example.test/f', 'https://xrelay.example.test/f', 'https://relay.example.test.evil.test/f', 'https://evil.test/relay.example.test', 'https://relay.example.test:8443/f', 'http://relay.example.test/f', 'https://user:pw@evil.test/f', '', 'not a url', 'ftp://relay.example.test/f', 'https://user:pw@relay.example.test/f']
  for (const u of yes) assert.equal(sameHost(u, BASE), true, u)
  for (const u of no) assert.equal(sameHost(u, BASE), false, u)
  assert.equal(sameHost('https://relay.example.test/f', ''), false)
})

test('#4394 念出：回 mime 與 base64；文字空白或超過一千字不打後台', async () => {
  const r = rig({ replies: { tts: { mime: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3]) } } })
  assert.deepEqual(await r.host.invoke('tts_speak', { text: ' 你好 ' }), { mime: 'audio/mpeg', audio: 'AQID' })
  assert.deepEqual(JSON.parse(r.calls[0].body), { text: '你好' })
  for (const text of ['  ', 'a'.repeat(1001)]) await assert.rejects(() => r.host.invoke('tts_speak', { text }))
  assert.equal(r.calls.length, 1)
})

test('#4394 瀏覽器代號：格式合法、兩個分頁共用同一個、登入登出不變', () => {
  const storage = memory()
  const a = createWebSession({ storage })
  const id = a.deviceId()
  assert.match(id, WEB_DEVICE_PATTERN)
  const b = createWebSession({ storage })
  assert.equal(b.deviceId(), id)
  b.setToken('x'); b.clearToken()
  assert.equal(b.deviceId(), id)
  assert.equal(storage.getItem(WEB_DEVICE_KEY), id)
  storage.setItem(WEB_DEVICE_KEY, 'bad')
  assert.match(createWebSession({ storage }).deviceId(), WEB_DEVICE_PATTERN)
  assert.notEqual(createWebSession({ storage: memory() }).deviceId(), createWebSession({ storage: memory() }).deviceId())
  assert.ok(LOCAL_KEYS.includes(WEB_DEVICE_KEY))
})

function clock() {
  const timers = []
  return { timers, set: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clear: h => { timers[h - 1] = null }, fire: i => timers[i].fn() }
}

test('#4394 在線回報：登入後立刻回報、之後每 60 秒一次、不帶平台與能力表；關分頁用保活請求送離線', async () => {
  const r = rig()
  const c = clock()
  const listeners = {}
  const win = { addEventListener: (e, f) => { listeners[e] = f }, removeEventListener: e => { delete listeners[e] } }
  const p = createPresence({ backend: r.backend, session: r.session, version: '0.3.54', screen: { visible: () => true, onVisibility: () => {} }, win, setTimer: c.set, clearTimer: c.clear, now: () => 1e9 })
  p.start()
  await until(() => r.calls.length > 0)
  assert.equal(c.timers[0].ms, PRESENCE_MS)
  assert.equal(PRESENCE_MS, 60_000)
  const body = JSON.parse(r.calls[0].body)
  assert.deepEqual(Object.keys(body).sort(), ['foreground', 'status', 'version', 'window_name'])
  assert.equal(body.status, 'online')
  listeners.pagehide()
  await until(() => r.calls.length > 1)
  const last = r.calls.at(-1)
  assert.deepEqual([last.action, JSON.parse(last.body).status, last.keepalive], ['asn_presence', 'offline', true])
  p.stop()
  assert.equal(listeners.pagehide, undefined)
  r.session.clearToken()
  const n = r.calls.length
  await p.beat(true)
  assert.equal(r.calls.length, n)
})

const retryOnly = set => (fn, ms) => (ms === BELL_JOIN_WAIT_MS ? 0 : set(fn, ms))
class FakeSocket {
  constructor(url) { this.url = url; this.sent = []; FakeSocket.all.push(this) }
  send(t) { this.sent.push(t) }
  close() { this.closed = true }
}
FakeSocket.all = []

test('#4394 門鈴：斷線照退避重連（間隔倍增、有上限），連續失敗到上限就停並通知；立刻重連的寫法會被抓到', async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(bellRetryDelay), [5000, 10000, 20000, 40000, 60000, 60000])
  assert.equal(BELL_RETRY_BASE_MS, 5000)
  assert.equal(BELL_RETRY_MAX_MS, 60000)
  FakeSocket.all = []
  const r = rig({ replies: { whoami: { json: { bell_topic: 'relay-bell-x' } } } })
  const c = clock()
  const down = []
  const bell = createBell({ backend: r.backend, base: BASE, anon: 'anon key', emit: () => {}, onDown: n => down.push(n), makeSocket: u => new FakeSocket(u), setTimer: retryOnly(c.set), clearTimer: c.clear, setBeat: () => 1, clearBeat: () => {}, log: () => {} })
  bell.start()
  for (let i = 0; i < BELL_MAX_FAILURES; i += 1) {
    await until(() => FakeSocket.all.length > i)
    const s = FakeSocket.all.at(-1)
    assert.equal(FakeSocket.all.length, i + 1)
    assert.equal(s.url, 'wss://relay.example.test/realtime/v1/websocket?apikey=anon%20key&vsn=1.0.0')
    s.onclose()
    if (i < BELL_MAX_FAILURES - 1) { assert.equal(c.timers.at(-1).ms, bellRetryDelay(i + 1)); c.timers.at(-1).fn() }
  }
  assert.deepEqual(down, [BELL_MAX_FAILURES])
  assert.equal(c.timers.length, BELL_MAX_FAILURES - 1)
  bell.reconnect()
  await until(() => FakeSocket.all.length > BELL_MAX_FAILURES)
  assert.equal(FakeSocket.all.length, BELL_MAX_FAILURES + 1)
})

test('#4394 門鈴：入群後送心跳、收到門鈴就叫收信，種類不合格當沒帶種類；入群成功把失敗次數歸零', async () => {
  FakeSocket.all = []
  const r = rig({ replies: { whoami: { json: { bell_topic: 'relay-bell-x' } } } })
  const rings = []
  const ups = []
  const beats = []
  const bell = createBell({ backend: r.backend, base: BASE, anon: 'a', emit: (e, p) => rings.push([e, p]), onDown: () => {}, onUp: () => ups.push(1), makeSocket: u => new FakeSocket(u), setTimer: () => 1, clearTimer: () => {}, setBeat: f => { beats.push(f); return 1 }, clearBeat: () => {}, log: () => {} })
  bell.start()
  await until(() => FakeSocket.all.length > 0)
  const s = FakeSocket.all[0]
  s.onopen()
  assert.equal(s.sent[0], joinFrame('relay-bell-x', 1))
  const msg = data => s.onmessage({ data: JSON.stringify(data) })
  msg({ event: 'phx_reply', topic: 'realtime:relay-bell-x', payload: { status: 'ok' } })
  assert.deepEqual([ups.length, beats.length], [1, 1])
  msg({ event: 'broadcast', topic: 'realtime:relay-bell-x', payload: { event: 'bell', payload: { kind: 'mail' } } })
  msg({ event: 'broadcast', topic: 'realtime:relay-bell-x', payload: { event: 'bell', payload: { kind: 'BAD KIND' } } })
  assert.deepEqual(rings, [['relay-bell', { kind: 'mail' }], ['relay-bell', { kind: 'mail' }], ['relay-bell', { kind: null }]], '第一則是連上當下補收')
  assert.equal(classify('不是 JSON', 't').kind, 'other')
  assert.equal(classify('{"event":"phx_close"}', 't').kind, 'down')
  bell.stop()
  assert.equal(s.closed, true)
})

test('#4394 網頁服務：登入才開在線回報與門鈴、登出就停並收起橫幅；門鈴放棄時顯示附「重新連線」的警告橫幅，按了再連', async () => {
  FakeSocket.all = []
  const r = rig({ replies: { whoami: { json: { bell_topic: 'relay-bell-x' } } } })
  r.session.clearToken()
  const shown = []
  const notice = { show: ctx => shown.push(['web_bell_down', 'warn', BELL_DOWN_ACTION, ctx.onAction]), hide: () => shown.push(['withdraw', 'web_bell_down']) }
  const win = { addEventListener: () => {}, removeEventListener: () => {} }
  const services = createWebServices({ backend: r.backend, session: r.session, base: BASE, anon: 'a', version: '0.3.54', screen: { visible: () => true, onVisibility: () => {} }, emit: () => {}, win, notice, bellDeps: { makeSocket: u => new FakeSocket(u), setTimer: retryOnly(f => { queueMicrotask(f); return 1 }), setBeat: () => 1, clearBeat: () => {}, log: () => {} } })
  assert.equal(r.calls.length, 0)
  r.session.setToken(TOKEN)
  try {
  await until(() => FakeSocket.all.length > 0 && r.calls.some(c => c.action === 'asn_presence'))
  assert.ok(r.calls.some(c => c.action === 'asn_presence') && r.calls.some(c => c.action === 'whoami'))
  assert.equal(FakeSocket.all.length > 0, true)
  let guard = 0
  while (!shown.some(x => x[0] === 'web_bell_down') && guard++ < BELL_MAX_FAILURES + 2) {
    const n = FakeSocket.all.length
    FakeSocket.all.at(-1).onclose()
    await until(() => FakeSocket.all.length > n || shown.some(x => x[0] === 'web_bell_down'))
  }
  const warn = shown.find(x => x[0] === 'web_bell_down')
  assert.deepEqual([warn[1], warn[2]], ['warn', '重新連線'])
  const before = FakeSocket.all.length
  warn[3]()
  await until(() => FakeSocket.all.length > before)
  assert.equal(FakeSocket.all.length, before + 1)
  } finally { r.session.clearToken() }
  assert.equal(FakeSocket.all.at(-1).closed, true)
  assert.equal(shown.at(-1)[0], 'withdraw')
  assert.equal(services.bell.failures() >= 0, true)
})

test('#4394 版本紀錄：只收版本號與日期合格的列、字數有上限；結果記十分鐘；讀不到講白話', async () => {
  const rows = [{ version: '0.3.54', released_on: '2026-12-21', items: ['  a  ', 3, 'x'.repeat(500)], platforms: ['windows'] }, { version: 'bad', items: [] }, { version: '0.3.53', released_on: 'nope', items: [] }]
  const parsed = parseReleases(rows)
  assert.deepEqual(parsed.map(p => [p.version, p.date]), [['0.3.54', '2026-12-21'], ['0.3.53', '']])
  assert.deepEqual([parsed[0].lines[0], parsed[0].lines[1].length], ['a', 400])
  let n = 0
  let t = 0
  const read = createSiteReleases({ base: BASE, anon: 'k', now: () => t, log: () => {}, fetchFn: async url => { n += 1; assert.ok(url.startsWith(`${BASE}/rest/v1/asn_site_releases`)); return { ok: true, json: async () => rows } } })
  await read(); await read()
  assert.equal(n, 1)
  await read({ force: true })
  t = 11 * 60 * 1000
  await read()
  assert.equal(n, 3)
  const fail = createSiteReleases({ base: BASE, anon: 'k', log: () => {}, fetchFn: async () => ({ ok: false, status: 500 }) })
  await assert.rejects(() => fail(), /暫時讀不到版本紀錄/)
})

test('#4394 指令名單：打後台的、自訂的與本機的合起來就是「有對應」那一份', () => {
  assert.equal(new Set(WEB_SUPPORTED_COMMANDS).size, WEB_SUPPORTED_COMMANDS.length)
  for (const c of ['relay_list', 'relay_send', 'relay_room_read', 'relay_group', 'relay_attachment_fetch', 'relay_attachment_save', 'tts_speak', 'site_releases', 'open_link']) assert.ok(WEB_SUPPORTED_COMMANDS.includes(c), c)
  for (const c of ['relay_set_avatar', 'relay_attachment_reveal', 'relay_launch']) assert.ok(!WEB_SUPPORTED_COMMANDS.includes(c), c)
})

test('#2040 網頁讀固定提醒：網址帶的是 partner=夥伴代號，只有這一個欄位', async () => {
  const r = rig({ replies: { partner_note: { json: {} } } })
  await r.host.invoke('android_partner_note', { partnerId: 'p_0123456789abcdef0123' }).catch(() => {})
  const sent = r.calls.find(c => c.action === 'partner_note')
  const query = [...new URL(sent.url).searchParams].filter(([k]) => k !== 'action')
  assert.deepEqual(query, [['partner', 'p_0123456789abcdef0123']])
})
