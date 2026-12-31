import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SRC, GATE, grab, rd, skip, boot, U1, U2 } from './_setup_phone_boot.mjs'
import * as chain from './_partner_sync_boot.mjs'

closeAtEnd()

const FILE = '20261231913000_setup_login_window'
const MIG = rd(`migrations/${FILE}.sql`)
const DOWN = rd(`rollback/${FILE}_down.sql`)
const FRESH = grab(rd('migrations/20261212234600_node_caps_no_rewrite.sql'), 'create or replace function relay.node_cap_fresh(')
const CAPS_PREV = rd('migrations/20261221930000_room_member_perm_read.sql')
const STEPS = rd('migrations/20261227501600_pair_steps.sql')
const CAPS_STEP = "('public.asn_relay_set_node_caps(text, jsonb)', '''dm_sync''', 1,\n        array['''room_perm'''],\n        array['''room_perm'', ''dm_sync''']),"
const UNAVAILABLE = '那台電腦開不了登入視窗，請到那台電腦登入'
const LIVE = rd('migrations/20261229832000_presence_live.sql')
const LIVE_FNS = [grab(LIVE, 'create or replace function relay.presence_live('), grab(LIVE, 'CREATE OR REPLACE FUNCTION public.asn_setup_request(')]
const toLive = async h => { await h.db.exec('alter table relay.asn_presence add column if not exists live_until timestamptz'); for (const f of LIVE_FNS) await h.db.exec(f) }
const askDef = async h => (await h.q("select pg_get_functiondef('public.asn_setup_request(uuid, text, text, text, text, text, text, text)'::regprocedure) d"))[0].d.replace(/\r/g, '')
const fn = (sql, name) => grab(sql, `create or replace function ${name}(`)
const CAPS_NOW = fn(CAPS_PREV, 'public.asn_relay_set_node_caps').replace("'room_perm')", "'room_perm', 'dm_sync')")

async function ready({ caps, version = '0.4.14', down = false } = {}) {
  const h = await boot('gate')
  await h.db.exec(FRESH)
  await h.db.exec(CAPS_NOW)
  await toLive(h)
  await h.db.exec(MIG)
  if (down) await h.db.exec(DOWN)
  await h.node('PC', { version, caps })
  const ask = (o = {}) => h.req({ kind: 'pi', mode: 'login_window', payload: null, sig: null, p_node: null, ...o })
  const status = async () => (await h.call('asn_setup_status', [U1])).find(n => n.id === 'PC').setup
  const row = async () => (await h.q("select kind, mode, status, detail from relay.setup_requests where node = 'PC'"))[0]
  return { ...h, ask, status, row }
}
const CAN = { login_window: 1 }

test('#6602 靜態：回復檔放回上一版的請求函式；能力鍵與電腦取請求那支只就地加減，不整支重寫；都只給 service_role；沒有註釋', () => {
  assert.ok(STEPS.includes(CAPS_STEP), '主線補 dm_sync 那一步的寫法變了，CAPS_NOW 要跟著改')
  for (const sql of [MIG, DOWN]) for (const name of ['asn_relay_set_node_caps', 'asn_relay_setup_poll', 'asn_setup_request']) assert.doesNotMatch(sql, new RegExp(`create or replace function public\\.${name}`, 'i'))
  const kindsBefore = "setup_requests_kind_check check (kind in ('claude', 'codex', 'agy', 'grok', 'minimax'))"
  assert.ok(chain.read('20261231061000_setup_login_grok_minimax.sql').includes(kindsBefore) && DOWN.includes(kindsBefore))
  for (const sql of [MIG, DOWN]) {
    assert.doesNotMatch(sql, /--/)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
    assert.equal(sql.match(/revoke all on function/g).length, 1)
    assert.equal(sql.match(/grant execute on function[^;]*to service_role;/g).length, 1)
  }
})

test('#6602 實跑：回報過能力的電腦收得到請求，做完回報，畫面查得到結果', { skip }, async () => {
  const h = await ready({ caps: CAN })
  assert.deepEqual(await h.ask(), { ok: true, already: false, state: 'pending' })
  assert.deepEqual(await h.poll('PC', '0.4.14'), { requested: true, requested_by: U1, kind: 'pi', mode: 'login_window' })
  assert.equal((await h.row()).status, 'taken')
  assert.deepEqual(await h.ask(), { ok: true, already: true, state: 'taken', kind: 'pi', mode: 'login_window' })
})

test('#6602 實跑：舊版、無視窗版、開關沒開（都沒回報這項能力）：當場回專用代碼，不留下請求', { skip }, async () => {
  for (const o of [{}, { version: '0.4.13' }, { caps: { login_phone: 1 } }, { version: '0.2.1' }]) {
    const h = await ready(o)
    assert.deepEqual(await h.ask(), { error: 'login_window_unavailable' }, JSON.stringify(o))
    assert.equal(await h.row(), undefined)
  }
})

test('#6602 實跑：送出後那台換成沒有這項能力的版本來取：不交給它，標成失敗並寫明原因，不靜默', { skip }, async () => {
  const h = await ready({ caps: CAN })
  await h.ask()
  await h.q("update relay.nodes set caps = '{\"login_phone\":1}' where id = 'PC'")
  assert.deepEqual(await h.poll('PC', '0.4.10'), { requested: false })
  assert.deepEqual(await h.row(), { kind: 'pi', mode: 'login_window', status: 'failed', detail: UNAVAILABLE })
})

test('#6602 實跑：身分檢查照舊：別人的電腦 not_found、手機 unsupported_platform、沒開著 asn_offline', { skip }, async () => {
  const h = await ready({ caps: CAN })
  assert.deepEqual(await h.ask({ user: U2 }), { error: 'not_found' })
  await h.node('PHONE', { platform: 'android', version: '0.4.14', caps: CAN })
  assert.deepEqual(await h.ask({ node: 'PHONE' }), { error: 'unsupported_platform' })
  await h.node('OFF', { caps: CAN })
  assert.deepEqual(await h.ask({ node: 'OFF' }), { error: 'asn_offline' })
})

test('#6602 實跑：pi 只配登入視窗、登入視窗只配 pi；帶了裝置碼欄位也不收', { skip }, async () => {
  const h = await ready({ caps: CAN })
  for (const bad of [{ mode: 'install' }, { mode: 'relogin' }, { mode: 'relogin_phone' }, { kind: 'claude' }, { kind: 'codex' }, { payload: '{}' }]) {
    assert.deepEqual(await h.ask(bad), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.equal(await h.row(), undefined)
})

test('#6602 實跑：原本的安裝與重新登入行為不變', { skip }, async () => {
  for (const mode of ['install', 'relogin']) {
    const h = await ready({ version: '0.4.13' })
    assert.deepEqual(await h.ask({ kind: 'claude', mode }), { ok: true, already: false, state: 'pending' })
    assert.deepEqual(await h.poll('PC', '0.4.13'), { requested: true, requested_by: U1, kind: 'claude', mode })
  }
  const old = await ready({ version: '0.2.10' })
  assert.deepEqual(await old.ask({ kind: 'claude', mode: 'relogin' }), { error: 'asn_outdated' })
})

test('#6602 實跑：能力收得下新的鍵與舊的鍵；回復後新的請求與鍵都不收，留著的請求清掉', { skip }, async () => {
  const h = await ready({ caps: CAN })
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { login_phone: 1, ask_show: 2, login_window: 1 }]), { ok: true })
  await h.ask()
  await h.db.exec(DOWN)
  assert.equal(await h.row(), undefined)
  assert.deepEqual((await h.q("select caps from relay.nodes where id = 'PC'"))[0].caps, { login_phone: 1, ask_show: 2 })
  assert.deepEqual(await h.ask(), { error: 'bad_request' })
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { login_window: 1 }]), { error: 'bad_request' })
  assert.deepEqual(await h.ask({ kind: 'claude', mode: 'install' }), { ok: true, already: false, state: 'pending' })
})

test('#6602 編號排在主線補 dm_sync 那一步之後', () => {
  assert.ok(FILE > '20261227501600_pair_steps', FILE)
})

test('#6602 實跑：加 login_window 時對話帳本要的 dm_sync 照收；回復後 dm_sync 也還在', { skip }, async () => {
  const h = await ready({ caps: CAN })
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { dm_sync: 1, room_perm: 1, login_window: 1 }]), { ok: true })
  assert.deepEqual((await h.q("select caps from relay.nodes where id = 'PC'"))[0].caps, { dm_sync: 1, room_perm: 1, login_window: 1 })
  await h.db.exec(MIG)
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { dm_sync: 2 }]), { ok: true })
  await h.db.exec(DOWN)
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { dm_sync: 1, room_perm: 1 }]), { ok: true })
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { login_window: 1 }]), { error: 'bad_request' })
})

const RESULT_CODES = [
  ["detail = '電腦沒有回報結果，已逾時', updated_at", "detail = '電腦沒有回報結果，已逾時', code = 'setup:no_report', params = null, replaced_code = null, updated_at"],
  ["detail = '這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN', updated_at", "detail = '這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN', code = 'setup:relogin_outdated', params = null, replaced_code = null, updated_at"],
]
const pollDef = async h => (await h.q("select pg_get_functiondef('public.asn_relay_setup_poll(text, text)'::regprocedure) d"))[0].d.replace(/\r/g, '')
async function patchResultCodes(h) {
  await h.db.exec('alter table relay.setup_requests add column if not exists code text, add column if not exists params jsonb, add column if not exists replaced_code text')
  let def = await pollDef(h)
  for (const [was, now] of RESULT_CODES) {
    assert.equal(def.split(was).length, 2, was)
    def = def.replace(was, now)
  }
  await h.db.exec(def)
}
const hasBoth = async h => {
  const def = await pollDef(h)
  return { window: def.includes("v_r.mode = 'login_window'"), codes: RESULT_CODES.every(([, now]) => def.includes(now)) }
}

test('#6602 實跑：電腦取請求那支先被別張就地改過（結果代碼，#6743 那種），再套這張：兩邊的改動都在', { skip }, async () => {
  const h = await boot('gate')
  await h.db.exec(FRESH)
  await h.db.exec(CAPS_NOW)
  await toLive(h)
  await patchResultCodes(h)
  await h.db.exec(MIG)
  assert.deepEqual(await hasBoth(h), { window: true, codes: true })
  await h.db.exec(DOWN)
  assert.deepEqual(await hasBoth(h), { window: false, codes: true })
})

test('#6602 實跑：先套這張，別張再就地改結果代碼：登入視窗那段不會被蓋掉，取請求照常', { skip }, async () => {
  const h = await ready({ caps: CAN })
  await patchResultCodes(h)
  assert.deepEqual(await hasBoth(h), { window: true, codes: true })
  await h.ask()
  assert.deepEqual(await h.poll('PC', '0.4.14'), { requested: true, requested_by: U1, kind: 'pi', mode: 'login_window' })
})

test('#6602 實跑：請求函式就地改，主線的在線算法（presence_live）留著；回復檔放回原樣', { skip }, async () => {
  const h = await boot('gate')
  await h.db.exec(FRESH)
  await h.db.exec(CAPS_NOW)
  await toLive(h)
  const before = await askDef(h)
  await h.db.exec(MIG)
  const after = await askDef(h)
  assert.equal(after.split('relay.presence_live(updated_at, live_until)').length, before.split('relay.presence_live(updated_at, live_until)').length)
  assert.doesNotMatch(after, /online_window\(\)/)
  assert.ok(after.includes("'login_window_unavailable'"))
  await h.db.exec(MIG)
  assert.equal(await askDef(h), after, '套兩次一樣')
  await h.db.exec(DOWN)
  assert.equal(await askDef(h), before)
})

test('#6602 實跑：照部署順序套到這張（含前一張加的 MiniMax）：MiniMax、Grok 的請求和能力照收，pi 登入視窗也收；回復後只拿掉 pi', { skip }, async () => {
  const mine = `${FILE}.sql`
  const db = await chain.boot(f => f <= mine)
  const PC = chain.PC
  const PHONE = 'pho1n1', KEY = 'B'.repeat(43)
  await db.exec(`
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform)
      values ('${PHONE}', '手機', 'k9', 'bell-ph', 'member', '${chain.T1}', '${chain.U1}', 'active', '手機', 'android');
    insert into relay.device_keys(node, tenant_id, sign_pub) values ('${PHONE}', '${chain.T1}', '${KEY}');
    insert into relay.asn_presence(node, window_name, status, version, updated_at) values ('${PC}', 'w', 'online', '0.9.0', now());`)
  const caps = c => chain.one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC, JSON.stringify(c)])
  const ask = (kind, mode) => chain.one(db, 'public.asn_setup_request(p_user => $1, p_node => $2, p_kind => $3, p_mode => $4)', [chain.U1, PC, kind, mode])
  const device = async kind => {
    const text = JSON.stringify({ v: 'asn-device-login-req-v1', rid: 'A'.repeat(22), t_node: PC, p_node: PHONE, vendor: kind, p_eph_pub: KEY, exp: Math.floor(Date.now() / 1000) + 600 })
    const r = await chain.one(db, 'public.asn_setup_request($1, $2, $3, $4, $5, $6)', [chain.U1, PC, kind, text, 'C'.repeat(86), PHONE])
    await db.exec('delete from relay.setup_requests')
    return r
  }
  assert.deepEqual(await caps({ login_phone: 1, login_grok: 1, login_minimax: 1, login_window: 1, dm_sync: 1 }), { ok: true })
  for (const kind of ['minimax', 'grok']) assert.equal((await device(kind)).ok, true, `${kind} 被這張蓋掉了`)
  assert.equal((await ask('pi', 'login_window')).ok, true)
  await db.exec('delete from relay.setup_requests')
  await db.exec(DOWN)
  assert.equal((await ask('pi', 'login_window')).error, 'bad_request')
  for (const kind of ['minimax', 'grok']) assert.equal((await device(kind)).ok, true, `回復時把 ${kind} 也拿掉了`)
  assert.deepEqual(await caps({ login_phone: 1, login_grok: 1, login_minimax: 1, dm_sync: 1 }), { ok: true })
})
