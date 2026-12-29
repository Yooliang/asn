import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { RETRY_FILE, retryText, SOURCE_FILE } from '../../../ci/gen-action-retry.mjs'
import { canResend as backendCanResend } from '../../../supabase/functions/_shared/action_retry.ts'
import { WEB_ALLOWED_ACTIONS } from '../../../supabase/functions/_shared/web_session.ts'
import { LINK_REST_MS } from '../../ui/lib/link/link-line.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { createBackend, SIGNED_OUT_CODE } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession, WEB_DEVICE_PATTERN } from '../../ui/lib/web/web-session.mjs'
import { canResend, UPLINK_MAX_BYTES } from '../../ui/lib/web/web-uplink.mjs'
import { BASE, memory, settle } from '../helpers/web-link-rig.mjs'
import { FLAGS, OWN_TRAFFIC, uplinkWorld } from '../helpers/web-uplink-rig.mjs'

const NODE = 'wrk9b2'
const KEY = '0f8fad5b-d9cb-469f-a165-70867728950e'
const SECRET_TEXT = '這句內文不能進記錄'
const SEND = { payload: { to_node: NODE, body: SECRET_TEXT, expects_reply: true } }
const PINS = { pins: { pins: ['a'], unpinned: [], rev: 1 } }
const OFFLINE = /連不上 ASN，請檢查網路/
const root = file => new URL(`../../../${file}`, import.meta.url)
const answers = rows => async (action, params, init) => { const row = rows[action]; return row ? (typeof row === 'function' ? row(params, init) : row) : null }
const run = (name, fn) => test(name, async () => {
  const worlds = []
  try { await fn(async o => { const w = await uplinkWorld(o); worlds.push(w); return w }) } finally { for (const w of worlds.reverse()) w.end() }
})
const failed = p => p.then(() => null, e => ({ message: e.message, code: e.code, status: e.status, backendCode: e.backendCode }))

run('#6205 旗標任一個沒開：連線接著也不送上行，全部照走 HTTPS', async make => {
  for (const missing of Object.keys(FLAGS)) {
    const w = await make({ env: { ...FLAGS, [missing]: undefined } })
    await w.tabs[0].host.invoke('relay_send', SEND)
    await w.tabs[0].host.invoke('relay_list')
    assert.deepEqual(w.ways(), { https: ['send', 'list'], link: [] }, missing)
    assert.equal(w.sockets.flatMap(s => s.sent).filter(f => f.t === 'req').length, 0, missing)
  }
})

run('#6205 旗標開而且連線接上：寄信、群組發言、讀取都從連線送，後台收到的跟 HTTPS 那一趟一樣，回應也一樣', async make => {
  const seen = []
  const api = async (action, params, init) => { if (OWN_TRAFFIC.includes(action)) return null; seen.push({ action, params, method: init?.method ?? 'GET', user: init.headers['x-asn-user'], web: init.headers['x-asn-web'] }); return { status: 200, body: { id: KEY, seq: 7, messages: [], echo: params } } }
  const steps = [
    ['relay_send', { payload: { ...SEND.payload, client_id: KEY } }], ['relay_room_post', { body: { room: 'g1', body: '嗨', reply_to: 3, client_id: KEY } }],
    ['relay_chat_history', { node: NODE, agent: null, limit: 20 }], ['relay_room_read', { room: 'g1', agent: null, since: 0, limit: 10, mark: true }], ['auth_chat_pins_set', PINS],
  ]
  const results = []
  for (const env of [{ ...FLAGS, ASN_LINK_WEB_UPLINK: '0' }, FLAGS]) {
    const w = await make({ env, api })
    seen.length = 0
    const got = []
    for (const [cmd, args] of steps) got.push(await w.tabs[0].host.invoke(cmd, args))
    results.push({ got, seen: seen.map(({ web, ...s }) => ({ ...s, web: WEB_DEVICE_PATTERN.test(web) })), ways: w.ways() })
  }
  const [https, link] = results
  const actions = ['send', 'room_post', 'chat_history', 'room_read', 'account_chat_pins']
  assert.deepEqual(https.ways, { https: actions, link: [] })
  assert.deepEqual(link.ways, { https: [], link: actions })
  assert.deepEqual(link.seen, https.seen)
  assert.deepEqual(link.got, https.got)
  assert.equal(link.seen[0].user, 'Bearer header.payload.web-login')
})

run('#6205 後台說只走 HTTPS、忙不過來、不認得這條連線：改走 HTTPS，不算失敗也不登出；只走 HTTPS 的記住，下次不繞路', async make => {
  const w = await make()
  const [tab] = w.tabs
  await tab.backend.ping('web_logout', { body: {} })
  await tab.backend.ping('web_logout', { body: {} })
  assert.deepEqual(w.ways(), { https: ['web_logout', 'web_logout'], link: ['web_logout'] })
  for (const [status, error] of [[429, 'busy'], [429, 'rate_limited'], [413, 'too_large'], [401, 'unauthorized']]) {
    w.uplink = (text, s) => s.push({ v: 1, t: 'res', id: JSON.parse(text).id, ok: false, status, err: error, b: { error } })
    const before = w.calls.length
    await tab.host.invoke('auth_chat_pins_set', PINS)
    assert.deepEqual(w.calls.slice(before), ['account_chat_pins'], error)
    assert.equal(tab.services.link.state(), 'connected', error)
  }
})

run('#6205 逾時照同一份重送清單：可重送的重送一次再改走 HTTPS，寄信與發言沿用同一個鍵；不能重送的直接失敗、講白話、不再打一次', async make => {
  for (const [cmd, args, action] of [['relay_list', {}, 'list'], ['relay_send', SEND, 'send'], ['relay_room_post', { body: { room: 'g1', body: SECRET_TEXT } }, 'room_post'], ['relay_room_read', { room: 'g1', agent: null, since: 5, limit: 10, mark: false }, 'room_read']]) {
    const keys = []
    const w = await make({ api: async (a, params) => { if (a === action) keys.push(params.client_id); return null } })
    w.uplink = () => {}
    const going = w.tabs[0].host.invoke(cmd, args)
    await settle()
    await w.tabs[0].time.pass(8000)
    assert.deepEqual(w.ways(), { https: [], link: [action, action] })
    const [first, second] = w.requests()
    assert.deepEqual(first, second)
    await w.tabs[0].time.pass(8000)
    await going
    assert.deepEqual(w.ways().https, [action])
    assert.deepEqual(keys, [first.b?.client_id])
    if (['send', 'room_post'].includes(action)) assert.match(keys[0], /^[0-9a-f-]{36}$/)
  }
  const w = await make()
  w.uplink = () => {}
  const [tab] = w.tabs
  const lost = failed(tab.host.invoke('auth_chat_pins_set', PINS))
  await settle()
  await tab.time.pass(8000)
  assert.match((await lost).message, OFFLINE)
  assert.deepEqual(w.ways(), { https: [], link: ['account_chat_pins'] })
})

run('#8857 帳號層的讀取逾時：重送一次再改走 HTTPS，畫面照樣拿到內容；同一個動作的寫入直接失敗、不再打一次', async make => {
  const prefs = { order: [NODE], shown: [], removed: [], rev: 1 }
  const projects = { projects: [], removed: [], members: [], rev: 4 }
  const rows = { account_name: { name: '小明' }, account_settings: { web_idle_minutes: 60 }, account_device_prefs: { prefs }, account_chat_pins: { pins: PINS.pins, owner: 'u1' }, account_projects: { projects, owner: 'u1' } }
  const api = answers(Object.fromEntries(Object.entries(rows).map(([action, body]) => [action, { status: 200, body }])))
  for (const [cmd, args, action, pick] of [
    ['auth_account_info', {}, 'account_name', v => [v.owner_name, '小明']],
    ['auth_web_idle_get', {}, 'account_settings', v => [v, 60]],
    ['auth_device_prefs_get', {}, 'account_device_prefs', v => [v.prefs, prefs]],
    ['auth_chat_pins_get', {}, 'account_chat_pins', v => [v.pins, PINS.pins]],
    ['auth_projects_get', { have: 3 }, 'account_projects', v => [v.projects, projects]],
  ]) {
    const w = await make({ api })
    w.uplink = () => {}
    const going = w.tabs[0].host.invoke(cmd, args)
    await settle()
    await w.tabs[0].time.pass(16_000)
    assert.deepEqual(...pick(await going), cmd)
    assert.deepEqual(w.ways(), { https: [action], link: [action, action] })
  }
  for (const [cmd, args, action] of [['auth_account_name_set', { name: '新名字' }, 'account_name'], ['auth_device_prefs_set', { prefs }, 'account_device_prefs'], ['auth_projects_set', { projects }, 'account_projects']]) {
    const w = await make({ api })
    w.uplink = () => {}
    const lost = failed(w.tabs[0].host.invoke(cmd, args))
    await settle()
    await w.tabs[0].time.pass(16_000)
    assert.match((await lost)?.message, OFFLINE)
    assert.deepEqual(w.ways(), { https: [], link: [action] })
  }
})

run('#6205 一次沒回應就先停用上行，直接走 HTTPS；過一陣子再用', async make => {
  const w = await make()
  const [tab] = w.tabs
  w.uplink = () => {}
  const lost = failed(tab.host.invoke('auth_chat_pins_set', PINS))
  await settle()
  await tab.time.pass(8000)
  await lost
  w.uplink = w.serve
  await tab.host.invoke('relay_list')
  assert.deepEqual(w.ways(), { https: ['list'], link: ['account_chat_pins'] })
  await tab.time.pass(LINK_REST_MS)
  await tab.host.invoke('relay_list')
  assert.deepEqual(w.ways(), { https: ['list'], link: ['account_chat_pins', 'list'] })
})

run('#8495 停用上行的那段時間裡時鐘往回一小時：馬上再試著從連線送，不會停用一小時', async make => {
  const w = await make()
  const [tab] = w.tabs
  w.uplink = () => {}
  const lost = failed(tab.host.invoke('auth_chat_pins_set', PINS))
  await settle()
  await tab.time.pass(8000)
  await lost
  w.uplink = w.serve
  tab.time.setBack(3_600_000)
  await tab.host.invoke('relay_list')
  assert.deepEqual(w.ways(), { https: [], link: ['account_chat_pins', 'list'] })
})

run('#6205 停用期間重新接上：馬上恢復從連線送，不等停用時間到', async make => {
  const w = await make()
  const [tab] = w.tabs
  w.uplink = () => {}
  const lost = failed(tab.host.invoke('auth_chat_pins_set', PINS))
  await settle()
  await tab.time.pass(8000)
  await lost
  w.uplink = w.serve
  w.sockets[0].drop(1006)
  await tab.time.pass(1000)
  await w.sockets.at(-1).accept()
  await settle()
  assert.equal(tab.services.link.state(), 'connected')
  await tab.host.invoke('relay_list')
  assert.deepEqual(w.ways(), { https: [], link: ['account_chat_pins', 'list'] })
})

run('#6205 送出後連線斷了、關了：可重送的改走 HTTPS，不能重送的直接失敗；還沒接回來時一律走 HTTPS', async make => {
  for (const cut of [(w, tab) => { w.sockets[0].drop(1006); return tab }, (w, tab) => { tab.services.link.stop(); return tab }]) {
    const w = await make()
    const [tab] = w.tabs
    w.uplink = () => {}
    const list = tab.host.invoke('relay_list')
    const pins = failed(tab.host.invoke('auth_chat_pins_set', PINS))
    await settle()
    cut(w, tab)
    await list
    assert.match((await pins).message, OFFLINE)
    assert.deepEqual(w.ways(), { https: ['list'], link: ['list', 'account_chat_pins'] })
    await tab.host.invoke('auth_chat_pins_set', PINS)
    assert.deepEqual(w.ways().https, ['list', 'account_chat_pins'])
  }
})

run('#6205 常駐層等不到後台：不知道有沒有做成，照重送清單決定改走 HTTPS 或回報失敗', async make => {
  for (const [status, error] of [[504, 'timeout'], [502, 'unreachable'], [502, 'response_too_large']]) {
    const w = await make()
    const [tab] = w.tabs
    w.uplink = (text, s) => s.push({ v: 1, t: 'res', id: JSON.parse(text).id, ok: false, status, err: error, b: { error } })
    await tab.host.invoke('relay_send', SEND)
    assert.match((await failed(tab.host.invoke('auth_chat_pins_set', PINS))).message, OFFLINE)
    assert.deepEqual(w.ways(), { https: ['send'], link: ['send', 'account_chat_pins'] }, error)
  }
})

run('#6205 後台真的拒絕：從連線回來的錯誤跟 HTTPS 一模一樣，不再打第二次', async make => {
  for (const [status, error] of [[403, 'web_forbidden'], [403, 'not_member'], [404, 'not_found'], [400, 'bad_request'], [500, 'internal']]) {
    const seen = []
    for (const env of [{ ...FLAGS, ASN_LINK_WEB_UPLINK: '0' }, FLAGS]) {
      const w = await make({ env, api: answers({ room_post: { status, body: { error } } }) })
      seen.push(await failed(w.tabs[0].backend.call('room_post', { body: { room: 'g1', body: '嗨' } })))
      assert.equal(w.ways().https.length + w.ways().link.length, 1, error)
    }
    assert.ok(seen[0], error)
    assert.deepEqual(seen[1], seen[0], error)
  }
})

run('#6205 沒占到名額的分頁沒有連線，自己走 HTTPS；接手連線之後才走連線', async make => {
  const w = await make({ tabs: 2 })
  await w.tabs[1].host.invoke('relay_send', SEND)
  assert.deepEqual(w.ways(), { https: ['send'], link: [] })
  await w.tabs[0].host.invoke('relay_send', SEND)
  assert.deepEqual(w.ways(), { https: ['send'], link: ['send'] })
  w.tabs[0].crash()
  await settle()
  await w.sockets[1].accept()
  await settle()
  await w.tabs[1].host.invoke('relay_send', SEND)
  assert.deepEqual(w.ways(), { https: ['send'], link: ['send', 'send'] })
  assert.equal(w.requests(1).length, 1)
})

run('#6205 太大的內容、不是 JSON 的回應、關頁那一下的離線回報：一律直接走 HTTPS', async make => {
  const w = await make()
  const { backend } = w.tabs[0]
  await backend.call('group_note_list', { body: { room: 'g1', pad: '字'.repeat(UPLINK_MAX_BYTES / 3) } })
  await backend.bytes('attach_url', { query: { id: KEY } })
  await backend.ping('read_sync', { body: { marks: [] }, keepalive: true })
  assert.deepEqual(w.ways(), { https: ['group_note_list', 'attach_url', 'read_sync'], link: [] })
})

run('#6205 連線還開著但已經登出、或送之前才發現登入過期：不從連線送，也不走 HTTPS，回「尚未登入」', async make => {
  for (const [name, leave] of [['已經登出', s => { s.clearToken(); return null }], ['送之前才發現過期', s => async () => s.clearToken()]]) {
    const w = await make()
    const [tab] = w.tabs
    const session = createWebSession({ storage: memory() })
    session.setToken('header.payload.web-login')
    const prepare = leave(session)
    const https = []
    const backend = createBackend({ base: BASE, session, prepare, log: () => {}, uplink: () => tab.services.link.uplink(), fetchFn: async url => { https.push(url); return new Response('{}') } })
    assert.ok(tab.services.link.uplink(), name)
    const out = [await failed(backend.call('list')), await failed(backend.ping('account_chat_pins', { body: PINS }))]
    assert.deepEqual([out.map(e => e?.code), w.requests(), https], [[SIGNED_OUT_CODE, SIGNED_OUT_CODE], [], []], name)
  }
})

run('#6205 登入憑證與內文只在框裡，不進記錄', async make => {
  const w = await make({ api: answers({ room_post: { status: 400, body: { error: 'bad_request' } } }) })
  const [tab] = w.tabs
  await failed(tab.backend.call('room_post', { body: { room: 'g1', body: SECRET_TEXT } }))
  assert.deepEqual([w.requests()[0].s, w.requests()[0].b.body], ['header.payload.web-login', SECRET_TEXT])
  w.uplink = () => {}
  const lost = failed(tab.backend.call('account_name', { body: { name: SECRET_TEXT } }))
  await settle()
  await tab.time.pass(8000)
  await lost
  assert.ok(w.logs.some(l => l.includes('account_name')) && w.logs.some(l => l.includes('room_post')))
  for (const l of w.logs) assert.ok(!l.includes('web-login') && !l.includes(SECRET_TEXT), l)
})

test('#6205 網頁用的重送清單由後台那份產生（只留網頁能用的動作），判斷也相同；網頁不能用的一律不重送', () => {
  const table = JSON.parse(fs.readFileSync(root(SOURCE_FILE), 'utf8'))
  assert.equal(fs.readFileSync(root(RETRY_FILE), 'utf8').replace(/\r\n/g, '\n'), retryText(table), '清單改了要重新產生：在倉庫根執行 node ci/gen-action-retry.mjs，兩個檔一起提交')
  const values = [undefined, null, '', 'x', KEY, 0, 5, -1, 1.5, true, '0', '12', ' 0', 'abc', '1'.repeat(16)]
  const listed = [...table.safe, ...Object.keys(table.keyed)]
  for (const action of listed.filter(a => !WEB_ALLOWED_ACTIONS.has(a))) assert.equal(canResend(action, { claim_key: 'x' }), false, action)
  for (const action of [...listed.filter(a => WEB_ALLOWED_ACTIONS.has(a)), 'set_name', 'toString', 'brand_new_action']) {
    for (const v of values) for (const key of ['client_id', 'claim_key', 'since']) assert.equal(canResend(action, { [key]: v }), backendCanResend(action, { [key]: v }), `${action} ${key}=${v}`)
    assert.equal(canResend(action, null), backendCanResend(action, null), action)
    for (const key of Object.values(table.unless).flat()) for (const v of [undefined, null, [], {}, false, 0]) assert.equal(canResend(action, { [key]: v }), backendCanResend(action, { [key]: v }), `${action} ${key}=${JSON.stringify(v)}`)
  }
})

run('#8451 後台多說的那一段（哪一位夥伴帶不進來）網頁版也看得到，走連線或走 HTTPS 都一樣', async make => {
  const api = answers({ group_create: { status: 400, body: { error: 'bad_member', scope: 'wrk9b2~p02' } } })
  for (const env of [{ ...FLAGS, ASN_LINK_WEB_UPLINK: '0' }, FLAGS]) {
    const w = await make({ env, api })
    const e = await failed(w.tabs[0].host.invoke('relay_group', { action: 'group_create', body: { name: '新的', members: [] } }))
    assert.deepEqual([e.message, e.backendCode, e.status], ['group_create HTTP 400 bad_member:wrk9b2~p02', 'bad_member', 400])
    assert.equal(groupErrorText(e, [{ key: 'wrk9b2~p02', label: '阿土' }]), '「阿土」不在你的名單裡，帶不進來。')
    assert.equal((env === FLAGS ? w.ways().link : w.ways().https).includes('group_create'), true)
  }
})
