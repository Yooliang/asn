import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { MIG, skip, ready, U1, U2, RID, body, bodyV2, SIG } from './_setup_phone_boot.mjs'
import { ACCOUNT_ACTIONS, handleAccountAction } from '../functions/_shared/account.ts'
import { parseAsnPresence, parseNodeCaps } from '../functions/_shared/asn_presence.ts'
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from '../functions/_shared/web_session.ts'

closeAtEnd()

const readTs = f => fs.readFileSync(new URL(`../functions/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const indexSrc = readTs('relay/index.ts')
const bearer = `Bearer ${'a'.repeat(40)}`

const bridge = (h, log = []) => ({
  verifyJwt: async () => ({ id: U1, email: null, name: null }),
  sha256Hex: async s => s,
  newSecrets: () => ({ key: 'k', bellTopic: 't' }),
  rpc: async (fn, args) => {
    log.push({ fn, args })
    const keys = Object.keys(args)
    try {
      const rows = (await h.db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])))).rows
      return { data: rows[0].r, error: null }
    } catch (e) {
      return { data: null, error: e }
    }
  },
})
const act = (deps, action, b) => handleAccountAction(deps, action, bearer, null, b)
const phoneReq = (o = {}) => ({ node: 'PC', kind: 'claude', mode: 'relogin_phone', payload: bodyV2(), sig: SIG, p_node: 'PH', ...o })

test('實跑：新 Edge 對新後台——手機簽章的授權請求走得通，進行中再送回 already 並帶新模式', { skip }, async () => {
  const h = await ready('mig')
  await h.openGate()
  const log = []
  const deps = bridge(h, log)
  const sent = phoneReq()
  assert.deepEqual(await act(deps, 'node_setup_request', sent), { status: 200, body: { ok: true, already: false, state: 'pending' }, asked: 'PC' })
  assert.deepEqual(log[0].args, { p_user: U1, p_node: 'PC', p_kind: 'claude', p_payload: sent.payload, p_sig: SIG, p_p_node: 'PH', p_mode: 'relogin_phone' })
  assert.deepEqual(await act(deps, 'node_setup_request', phoneReq({ payload: bodyV2({ rid: 'Z'.repeat(22) }) })),
    { status: 200, body: { ok: true, already: true, state: 'pending', kind: 'claude', mode: 'relogin_phone' }, asked: 'PC' })
})

test('實跑：新 Edge 對新後台——沒開下限時回 409 asn_outdated；簽章欄缺任何一個、種類不是 claude 都在 Edge 就擋下、不碰資料庫', { skip }, async () => {
  const h = await ready('mig', { version: '0.3.9' })
  const log = []
  const deps = bridge(h, log)
  assert.deepEqual(await act(deps, 'node_setup_request', phoneReq({ payload: body() })), { status: 409, body: { error: 'asn_outdated' } })
  const before = log.length
  for (const b of [phoneReq({ payload: undefined }), phoneReq({ sig: undefined }), phoneReq({ p_node: undefined }), phoneReq({ kind: 'codex' }), phoneReq({ kind: 'agy' }), phoneReq({ mode: 'relogin_phone2' }), phoneReq({ mode: 'RELOGIN_PHONE' })]) {
    assert.equal((await act(deps, 'node_setup_request', b)).status, 400, JSON.stringify(b).slice(0, 80))
  }
  assert.equal(log.length, before)
})

test('實跑：新 Edge 對放寬到 0.3.20 的後台——0.3.19 回 409 asn_outdated、0.3.20 收下', { skip }, async () => {
  const low = await ready('gate', { version: '0.3.19' })
  assert.deepEqual(await act(bridge(low, []), 'node_setup_request', phoneReq()), { status: 409, body: { error: 'asn_outdated' } })
  const top = await ready('gate', { version: '0.3.20' })
  assert.deepEqual(await act(bridge(top, []), 'node_setup_request', phoneReq()), { status: 200, body: { ok: true, already: false, state: 'pending' }, asked: 'PC' })
})

test('實跑：舊呼叫形狀不變——install 兩參數、relogin 多帶 p_mode；codex 照舊帶本文', { skip }, async () => {
  const h = await ready('mig')
  await h.node('OLD', { version: '0.2.27' })
  const log = []
  const deps = bridge(h, log)
  assert.deepEqual(await act(deps, 'node_setup_request', { node: 'OLD', mode: 'install' }), { status: 200, body: { ok: true, already: false, state: 'pending' }, asked: 'OLD' })
  assert.deepEqual(log[0].args, { p_user: U1, p_node: 'OLD' })
  await h.db.query('delete from relay.setup_requests')
  await act(deps, 'node_setup_request', { node: 'OLD', mode: 'relogin' })
  assert.deepEqual(log[1].args, { p_user: U1, p_node: 'OLD', p_mode: 'relogin' })
})

test('實跑：新 Edge 對舊後台——新模式回 400（舊函式不收），讀公鑰回 500 且不洩漏內容，舊的安裝與重新登入照常', { skip }, async () => {
  const h = await ready('prev')
  await h.node('OLD', { version: '0.2.27' })
  const deps = bridge(h)
  assert.deepEqual(await act(deps, 'node_setup_request', phoneReq()), { status: 400, body: { error: 'bad_request' } })
  const r = await act(deps, 'node_device_key', { node: 'PC' })
  assert.equal(r.status, 500)
  assert.deepEqual(r.body, { error: 'internal' })
  assert.equal((await act(deps, 'node_setup_request', { node: 'OLD', mode: 'install' })).status, 200)
})

test('實跑：舊 Edge 的呼叫形狀打到新後台——舊模式照舊，新模式不會被舊 Edge 送出', { skip }, async () => {
  const h = await ready('mig')
  await h.node('OLD', { version: '0.2.27' })
  assert.deepEqual((await h.q('select public.asn_setup_request(p_user => $1, p_node => $2) r', [U1, 'OLD']))[0].r, { ok: true, already: false, state: 'pending' })
  assert.deepEqual((await h.q('select public.asn_relay_setup_poll($1, $2) r', ['OLD', '0.2.27']))[0].r, { kind: 'claude', mode: 'install', requested: true, requested_by: U1 })
})

test('實跑：讀公鑰動作——本人的節點回公鑰、別人的 403、沒金鑰 404、格式錯 400、沒憑證 401；body 的使用者被忽略', { skip }, async () => {
  const h = await ready('mig')
  const log = []
  const deps = bridge(h, log)
  assert.deepEqual(await act(deps, 'node_device_key', { node: 'PC', p_user: U2, user: U2 }), { status: 200, body: { sign_pub: 'T'.repeat(43), signed: false } })
  assert.deepEqual(log[0].args, { p_user: U1, p_node: 'PC' })
  assert.deepEqual(await handleAccountAction({ ...deps, verifyJwt: async () => ({ id: U2, email: null, name: null }) }, 'node_device_key', bearer, null, { node: 'PC' }), { status: 403, body: { error: 'forbidden' } })
  await h.node('NOKEY')
  assert.deepEqual(await act(deps, 'node_device_key', { node: 'NOKEY' }), { status: 404, body: { error: 'no_key' } })
  assert.deepEqual(await act(deps, 'node_device_key', { node: 'NOPE' }), { status: 403, body: { error: 'forbidden' } })
  const n = log.length
  for (const b of [null, {}, { node: 5 }, { node: 'a b' }, { node: '' }, { node: 'x'.repeat(65) }]) assert.equal((await act(deps, 'node_device_key', b)).status, 400, JSON.stringify(b))
  assert.equal(log.length, n)
  assert.equal((await handleAccountAction(deps, 'node_device_key', null, null, { node: 'PC' })).status, 401)
  assert.equal(log.length, n)
  const odd = { ...deps, rpc: async () => ({ data: { sign_pub: 'not-a-key' }, error: null }) }
  assert.deepEqual(await act(odd, 'node_device_key', { node: 'PC' }), { status: 404, body: { error: 'no_key' } })
  const wide = { ...deps, rpc: async () => ({ data: { sign_pub: 'T'.repeat(43), platform: 'linux', extra: 1 }, error: null }) }
  assert.deepEqual((await act(wide, 'node_device_key', { node: 'PC' })).body, { sign_pub: 'T'.repeat(43), signed: false }, '只轉出公鑰')
})

test('在線回報：能力只收白名單鍵與 1 到 99 的整數，其餘丟掉、不拒絕整筆；沒帶就沒有這個欄位', () => {
  const ok = { window_name: 'H-ASN', version: '0.3.0', status: 'online' }
  assert.deepEqual(parseAsnPresence({ ...ok, caps: { login_phone: 1 } }).caps, { login_phone: 1 })
  assert.deepEqual(parseAsnPresence({ ...ok, caps: { login_phone: 99, other: 3 } }).caps, { login_phone: 99 })
  for (const bad of [{ login_phone: 0 }, { login_phone: 100 }, { login_phone: 1.5 }, { login_phone: '1' }, { login_phone: true }, { login_phone: null }, { other: 1 }, {}, [1], 'x', 5, null]) {
    const r = parseAsnPresence({ ...ok, caps: bad })
    assert.ok(r, JSON.stringify(bad))
    assert.equal('caps' in r, false, JSON.stringify(bad))
  }
  assert.equal('caps' in parseAsnPresence(ok), false)
  assert.deepEqual(parseNodeCaps({ login_phone: 2 }), { login_phone: 2 })
})

test('網頁分類：讀公鑰動作是帳號動作、網頁禁止、不在放行清單', () => {
  assert.ok(ACCOUNT_ACTIONS.has('node_device_key'))
  assert.ok(WEB_DENIED_ACTIONS.has('node_device_key'))
  assert.ok(!WEB_ALLOWED_ACTIONS.has('node_device_key'))
})

test('index.ts 的接法：能力在平台之後、取走請求之前寫入，只在不是 offline 時寫，失敗只記 log；新模式的 setup_mode 轉給節點', () => {
  const at = s => { const i = indexSrc.indexOf(s); assert.ok(i >= 0, s); return i }
  const platform = at('asn_relay_set_node_platform", { p_node: me.id')
  const caps = at('asn_relay_set_node_caps", { p_node: me.id, p_caps: p.caps }')
  const poll = at('asn_relay_setup_poll"')
  assert.ok(platform < caps && caps < poll)
  assert.ok(indexSrc.slice(caps - 80, caps).includes('p.caps && p.status !== "offline"'))
  assert.ok(indexSrc.slice(caps, caps + 200).includes('console.warn("set_node_caps"'))
  assert.ok(indexSrc.includes('if (s.data.mode === "relogin" || s.data.mode === "relogin_phone" || s.data.mode === "login_window") setup.setup_mode = s.data.mode;'))
  assert.ok(MIG.includes('asn_relay_set_node_caps') && MIG.includes('asn_device_key_get'))
})
