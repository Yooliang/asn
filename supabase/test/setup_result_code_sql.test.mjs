import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { handleAccountAction } from '../functions/_shared/account.ts'
import { setupView } from '../../app/ui/lib/mobile/mobile-setup.mjs'
import { fetchView } from '../../app/ui/lib/mobile/mobile-device-login.mjs'
import { remoteUpdateView } from '../../app/ui/lib/update/remote-update.mjs'

closeAtEnd()

const F = '20270102030000_setup_result_code.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const before = files.filter(f => f < F)
const NO_REPORT = '電腦沒有回報結果，已逾時'
const OUTDATED = '這台電腦的 ASN 版本太舊，不支援從手機重新登入，請先更新 ASN'
const FNS = {
  asn_relay_setup_result: { was: 'text, boolean, text, text', sig: 'text, boolean, text, text, text, jsonb, text' },
  asn_relay_setup_poll: { sig: 'text, text' },
  asn_setup_status: { sig: 'uuid' },
  asn_setup_code_fetch: { sig: 'uuid, text' },
  asn_relay_asn_update_result: { was: 'text, boolean, text', sig: 'text, boolean, text, text, jsonb' },
  asn_update_status: { sig: 'uuid' },
}
const editsOf = sql => [...sql.matchAll(/^ {6}\((\d+), '(\w+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\),?$/gm)].map(([, at, fn, from, to]) => ({ at: Number(at), fn, from: from.replaceAll("''", "'"), to: to.replaceAll("''", "'") }))

test('#6696 靜態：六支函式都只就地換幾段、不整支重寫；回復檔是同一批反過來換，並拿掉欄位', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  const edits = editsOf(mig)
  assert.deepEqual(edits.map(e => e.at), edits.map((_, i) => i + 1))
  assert.deepEqual([...new Set(edits.map(e => e.fn))], Object.keys(FNS))
  assert.deepEqual(editsOf(down), edits.map(({ at, fn, from, to }) => ({ at, fn, from: to, to: from })))
  for (const [name, { was, sig }] of Object.entries(FNS)) {
    if (!was) continue
    const acl = s => `revoke all on function public.${name}(${s}) from public, anon, authenticated;\ngrant execute on function public.${name}(${s}) to service_role;`
    assert.ok(mig.includes(acl(sig)), name)
    assert.ok(down.includes(acl(was)), `${name} 回復`)
  }
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|\/\*|create or replace function public\./i)
  }
  assert.deepEqual(destructiveParts(mig), [])
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2'
const PHONE = 'phn7c1'
const RID = 'A'.repeat(22)
const BEARER = `Bearer ${'a'.repeat(40)}`
const NONE = { code: null, params: null }

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of before) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

const index = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
function edgeAction(action) {
  const at = index.indexOf(`  if (action === "${action}"`)
  assert.ok(at >= 0, action)
  const block = index.slice(at, index.indexOf('\n  }\n', at) + 4)
  return new Function(`${stripTypeScriptTypes(`async function run(action, req, db, me, json, console) {\n${block}\n}`)}\nreturn run`)()
}

async function world({ stage = 'mig', first = async () => {} } = {}) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  await first(db)
  if (stage !== 'prev') await db.exec(mig)
  if (stage === 'down') await db.exec(down)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at) values
      ('${PC}', '家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', now()),
      ('${PHONE}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android', now());
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC}', 'w', '0.4.13', 'online', now());
    insert into relay.device_keys(node, tenant_id, sign_pub) values ('${PHONE}', '${T1}', '${'P'.repeat(43)}');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    try {
      const types = (await db.query("select a.param, format_type(t.oid, null) type from pg_proc p, unnest(p.proargnames, p.proargtypes::oid[]) a(param, type) join pg_type t on t.oid = a.type where p.oid = $1::regproc", [`public.${fn}`])).rows
      const typeOf = k => types.find(t => t.param === k)?.type ?? 'text'
      return { data: (await db.query(`select public.${fn}(${keys.map(k => `${k} => b.${k}`).join(', ')}) r from json_to_record($1::json) b(${keys.map(k => `${k} ${typeOf(k)}`).join(', ')})`, [JSON.stringify(args)])).rows[0].r, error: null }
    } catch (error) { return { data: null, error } }
  }
  const errors = []
  const edge = (action, body) => edgeAction(action)(action, { method: 'POST', json: async () => body }, { rpc }, { id: PC }, (status, out) => ({ status, body: out }), { error: e => errors.push(e) })
  const deps = { verifyJwt: async () => ({ id: U1, email: null, name: null }), sha256Hex: async s => s, newSecrets: () => ({ key: 'k', bellTopic: 't' }), rpc }
  const account = async (action, body = {}) => {
    const r = await handleAccountAction(deps, action, BEARER, null, body)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body
  }
  const pick = (body, key) => body.nodes.find(n => n.id === PC)[key]
  return {
    db, one, rpc, edge, errors,
    setupResult: body => edge('asn_setup_result', body),
    updateResult: body => edge('asn_update_result', body),
    setupStatus: () => account('node_setup_status'),
    updateStatus: () => account('node_update_status'),
    setup: async () => pick(await account('node_setup_status'), 'setup'),
    update: async () => pick(await account('node_update_status'), 'update'),
    fetch: () => account('node_setup_code_fetch', { rid: RID }),
    askSetup: async (o = {}) => {
      const exp = Math.floor(Date.now() / 1000) + 600
      const payload = { v: 'asn-device-login-req-v1', rid: RID, t_node: PC, p_node: PHONE, vendor: 'codex', p_eph_pub: 'B'.repeat(43), exp }
      const device = o.kind === 'codex' ? { p_payload: payload, p_sig: 'C'.repeat(86), p_p_node: PHONE } : {}
      const r = await rpc('asn_setup_request', { p_user: U1, p_node: PC, p_kind: o.kind ?? 'claude', p_mode: o.mode ?? 'install', ...device })
      assert.deepEqual({ ok: r.data?.ok, already: r.data?.already }, { ok: true, already: false }, JSON.stringify(r))
    },
    takeSetup: async (version = '0.4.13') => (await one('public.asn_relay_setup_poll($1, $2)', [PC, version])).requested,
    askUpdate: async () => assert.equal((await rpc('asn_update_request', { p_user: U1, p_node: PC })).data.already, false),
    takeUpdate: async () => assert.equal((await one('public.asn_relay_asn_update_poll($1, $2)', [PC, '0.4.13'])).requested, true),
    age: (table, column, minutes) => db.query(`update relay.${table} set ${column} = now() - interval '${minutes} minutes' where node = '${PC}'`),
  }
}
const without = ({ at, ...rest }) => {
  assert.ok(at)
  return rest
}

const defOf = async (db, name) => (await db.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [name])).rows.map(r => r.d)
const swap = (name, from, to) => async db => {
  const [def] = await defOf(db, name)
  assert.equal(def.split(from).length, 2, from)
  await db.exec(def.replace(from, () => to))
}

test('#6696 實跑：套用後只多了那幾段，主線後來改過的照舊（MiniMax、Grok 登入還在）；每支都只有一個簽名', { skip }, async () => {
  const [was, now] = [await world({ stage: 'prev' }), await world()]
  for (const name of Object.keys(FNS)) {
    const [before, after] = [await defOf(was.db, name), await defOf(now.db, name)]
    assert.deepEqual([before.length, after.length], [1, 1], name)
    assert.equal(after[0], editsOf(mig).filter(e => e.fn === name).reduce((text, { from, to }) => text.replace(from, () => to), before[0]), name)
    assert.notEqual(after[0], before[0], name)
  }
  assert.match((await defOf(now.db, 'asn_relay_setup_poll'))[0], /'codex', 'grok', 'minimax'/)
})

test('#6696 實跑：套用前與套用後別人又改了同一支函式，改的那段都留著', { skip }, async () => {
  const line = ['if v_r.kind not in (', 'if v_r.mode <> \'other\' and v_r.kind not in (']
  const w = await world({ first: swap('asn_relay_setup_poll', ...line) })
  const has = async text => (await defOf(w.db, 'asn_relay_setup_poll'))[0].includes(text)
  assert.deepEqual([await has(line[1]), await has("code = 'setup:no_report'")], [true, true])
  await swap('asn_relay_setup_poll', 'select sign_pub into v_pub', 'select  sign_pub into v_pub')(w.db)
  await w.db.exec(down)
  assert.deepEqual([await has(line[1]), await has('select  sign_pub into v_pub'), await has('setup:no_report')], [true, true, false])
})

test('#6696 實跑：要換的那段對不上就停下報錯，什麼都沒改', { skip }, async () => {
  const w = await world({ stage: 'prev' })
  await swap('asn_relay_setup_poll', NO_REPORT, '沒有回報')(w.db)
  const was = await Promise.all(Object.keys(FNS).map(n => defOf(w.db, n)))
  await assert.rejects(w.db.exec(mig), /asn_relay_setup_poll：找不到唯一一處/)
  await w.db.exec('rollback')
  assert.deepEqual(await Promise.all(Object.keys(FNS).map(n => defOf(w.db, n))), was)
  assert.equal((await w.db.query("select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'setup_requests' and column_name = 'code'")).rows[0].n, 0)
})

test('#6696 實跑：安裝結果帶代碼——後台收下，兩個查詢都帶得回來', { skip }, async () => {
  const w = await world()
  await w.askSetup({ kind: 'codex' })
  assert.deepEqual(await w.fetch(), { state: 'waiting', status: 'pending', detail: null })
  assert.equal(await w.takeSetup(), true)
  const sent = { ok: true, detail: '已替這台登入 Codex', code: 'setup:device_done', params: { vendor: 'Codex', n: 2 }, replaced: '這次是因為原本的跑不起來才重新安裝的', replaced_code: 'setup:replaced_broken' }
  assert.deepEqual(await w.setupResult(sent), { status: 200, body: { ok: true } })
  const { ok, ...shown } = sent
  assert.deepEqual(without(await w.setup()), { state: 'done', ...shown })
  assert.deepEqual(await w.fetch(), { state: 'waiting', status: 'done', detail: sent.detail, code: sent.code, params: sent.params })
})

test('#6696 實跑：遠端更新失敗帶代碼——後台收下，查詢帶得回來；成功照舊清掉那筆', { skip }, async () => {
  const w = await world()
  await w.askUpdate()
  assert.deepEqual(without(await w.update()), { state: 'pending', detail: null })
  await w.takeUpdate()
  assert.deepEqual(await w.updateResult({ ok: false, detail: '下載中斷', code: 'update:download_cut', params: { version: '0.4.14' } }), { status: 200, body: { ok: true } })
  assert.deepEqual(without(await w.update()), { state: 'failed', detail: '下載中斷', code: 'update:download_cut', params: { version: '0.4.14' } })
  await w.age('asn_update_requests', 'updated_at', 2)
  await w.askUpdate()
  await w.takeUpdate()
  assert.equal((await w.updateResult({ ok: true, detail: '已是最新版', code: 'update:latest' })).status, 200)
  assert.equal(await w.update(), null)
})

test('#6696 實跑：舊版橋不送新欄位照舊，重新要求後看不到也留不下上一次的代碼', { skip }, async () => {
  const w = await world()
  await w.askSetup()
  await w.takeSetup()
  await w.setupResult({ ok: false, detail: '第一次', code: 'setup:first', params: { n: 1 }, replaced: '重裝', replaced_code: 'setup:again' })
  assert.equal((await w.setup()).code, 'setup:first')
  await w.age('setup_requests', 'updated_at', 2)
  await w.askSetup()
  assert.deepEqual(without(await w.setup()), { state: 'pending', detail: null, replaced: null })
  await w.takeSetup()
  assert.deepEqual(without(await w.setup()), { state: 'taken', detail: null, replaced: null })
  assert.deepEqual(await w.setupResult({ ok: false, detail: '第二次', replaced: null }), { status: 200, body: { ok: true } })
  assert.deepEqual(without(await w.setup()), { state: 'failed', detail: '第二次', replaced: null, replaced_code: null, ...NONE })

  await w.askUpdate()
  await w.takeUpdate()
  await w.updateResult({ ok: false, detail: '第一次', code: 'update:first', params: { n: 1 } })
  await w.age('asn_update_requests', 'updated_at', 2)
  await w.askUpdate()
  await w.takeUpdate()
  assert.deepEqual(without(await w.update()), { state: 'taken', detail: null })
  assert.deepEqual(await w.updateResult({ ok: false, detail: '第二次' }), { status: 200, body: { ok: true } })
  assert.deepEqual(without(await w.update()), { state: 'failed', detail: '第二次', ...NONE })
})

test('#6696 實跑：舊版後台程式的呼叫與改名前的函式名都還接得到新函式', { skip }, async () => {
  const w = await world()
  await w.askSetup()
  await w.takeSetup()
  assert.deepEqual(await w.rpc('asn_relay_setup_result', { p_node: PC, p_ok: false, p_detail: '壞了', p_replaced: null }), { data: { ok: true }, error: null })
  assert.equal((await w.setup()).detail, '壞了')
  for (const name of ['asn_relay_asn_update_result', 'irori_relay_asn_update_result']) {
    await w.askUpdate()
    await w.takeUpdate()
    assert.deepEqual(await w.rpc(name, { p_node: PC, p_ok: false, p_detail: name }), { data: { ok: true }, error: null })
    assert.equal((await w.update()).detail, name)
    await w.age('asn_update_requests', 'updated_at', 2)
  }
})

const BAD_CODES = ['', 'setup', 'setup:', ':x', '[setup:x]', 'Setup:x', 'setup:X', 'setup:a b', 'setup:a-b', 'setup:x\n', 'setup:失敗', '1setup:x', 'setup:x:y', `setup:${'x'.repeat(75)}`, 5, true, ['setup:x'], { code: 'setup:x' }]
const BAD_PARAMS = ['x', 5, true, [], ['x'], { A: 'x' }, { 'a b': 'x' }, { ['k'.repeat(31)]: 'x' }, { a: null }, { a: true }, { a: ['x'] }, { a: { b: 'x' } }, { a: 'x\ny' }, { a: 'x'.repeat(1000) }]
const GOOD = [
  { code: `setup:${'x'.repeat(74)}` }, { code: 'my_part2:step_2' }, { code: 'setup:x', params: {} },
  { code: 'setup:x', params: { why: 'login:no_field', exit_code: -1, name: '引號"、}、\\、中文' } }, { code: 'setup:x', params: { a: 'x'.repeat(990) } },
]

test('#6696 實跑：代碼或參數格式不對回 400、那筆維持原狀，改對再送就收', { skip }, async () => {
  const w = await world()
  const bad = [...BAD_CODES.map(code => ({ code })), ...BAD_PARAMS.map(params => ({ code: 'setup:x', params })), { params: { a: 'x' } }]
  const routes = [
    { ask: async () => { await w.askSetup(); await w.takeSetup() }, send: w.setupResult, read: w.setup, table: 'setup_requests', extra: BAD_CODES.map(replaced_code => ({ replaced_code })) },
    { ask: async () => { await w.askUpdate(); await w.takeUpdate() }, send: w.updateResult, read: w.update, table: 'asn_update_requests', extra: [] },
  ]
  for (const { ask, send, read, table, extra } of routes) {
    await ask()
    for (const fields of [...bad, ...extra]) {
      assert.deepEqual(await send({ ok: false, detail: '不該存進去', ...fields }), { status: 400, body: { error: 'bad_request' } }, `${table} ${JSON.stringify(fields).slice(0, 80)}`)
      assert.equal((await read()).state, 'taken')
    }
    for (const fields of GOOD) {
      await w.db.query(`update relay.${table} set status = 'taken' where node = '${PC}'`)
      assert.equal((await send({ ok: false, detail: '收下', ...fields })).status, 200, JSON.stringify(fields).slice(0, 80))
      const { code, params } = await read()
      assert.deepEqual({ code, params }, { params: null, ...fields })
    }
  }
  assert.deepEqual(w.errors, [])
})

test('#6696 實跑：後台自己填的兩句也帶代碼，不會留著上一次的', { skip }, async () => {
  const w = await world()
  const first = async mode => {
    await w.askSetup({ mode })
    await w.takeSetup()
    await w.setupResult({ ok: false, detail: '上一次', code: 'setup:first', params: { n: 1 }, replaced_code: 'setup:again' })
    await w.age('setup_requests', 'updated_at', 2)
    await w.askSetup({ mode })
  }
  const timedOut = { state: 'failed', detail: NO_REPORT, replaced: null, code: 'setup:no_report', params: null, replaced_code: null }
  await first('install')
  await w.takeSetup()
  await w.age('setup_requests', 'updated_at', 41)
  assert.deepEqual(without(await w.setup()), timedOut)
  assert.equal(await w.takeSetup(), false)
  assert.deepEqual(without(await w.setup()), timedOut)
  await w.age('setup_requests', 'updated_at', 2)
  await first('relogin')
  assert.equal(await w.takeSetup('0.2.17'), false)
  assert.deepEqual(without(await w.setup()), { state: 'failed', detail: OUTDATED, replaced: null, code: 'setup:relogin_outdated', params: null, replaced_code: null })
})

const OLD_CLIENT = {
  setupStateOf(nodes, node) {
    const row = Array.isArray(nodes) ? nodes.find(n => n && n.id === node) : null
    const st = row?.setup
    if (!st || typeof st !== 'object') return null
    const state = ['pending', 'taken', 'done', 'failed'].includes(st.state) ? st.state : null
    return state ? { state, detail: String(st.detail ?? '').slice(0, 300), replaced: String(st.replaced ?? '').slice(0, 300) } : null
  },
  setupDeviceFetch(v) {
    const s = k => (typeof v[k] === 'string' ? v[k] : '')
    return s('state') === 'waiting' ? { state: 'waiting', status: s('status'), detail: s('detail').slice(0, 300) } : { state: s('state') }
  },
  mineFromStatus(res) {
    const out = {}
    for (const n of Array.isArray(res?.nodes) ? res.nodes : []) {
      if (!n || typeof n.id !== 'string' || !n.id) continue
      const u = n.update
      const ok = u && typeof u === 'object' && ['pending', 'taken', 'failed'].includes(u.state)
      out[n.id] = ok ? { state: u.state, detail: typeof u.detail === 'string' ? u.detail : '' } : null
    }
    return out
  },
}

test('#6696 實跑：用 fe30d28b 那版用戶端的解析讀新的回應，照舊拿到中文句', { skip }, async () => {
  const w = await world()
  await w.askSetup({ kind: 'codex' })
  await w.takeSetup()
  await w.setupResult({ ok: false, detail: '登入逾時，代碼已經失效', code: 'setup:device_timeout', params: { n: 1 }, replaced: '這次是重新安裝的', replaced_code: 'setup:replaced_broken' })
  const st = OLD_CLIENT.setupStateOf((await w.setupStatus()).nodes, PC)
  assert.deepEqual(st, { state: 'failed', detail: '登入逾時，代碼已經失效', replaced: '這次是重新安裝的' })
  assert.equal(setupView(st).text, '登入逾時，代碼已經失效')
  const fetched = OLD_CLIENT.setupDeviceFetch(await w.fetch())
  assert.deepEqual(fetched, { state: 'waiting', status: 'failed', detail: '登入逾時，代碼已經失效' })
  assert.deepEqual(fetchView(fetched, 'codex'), { stage: 'done', ok: false, text: '登入逾時，代碼已經失效' })
  await w.askUpdate()
  await w.takeUpdate()
  await w.updateResult({ ok: false, detail: '下載中斷', code: 'update:download_cut' })
  const mine = OLD_CLIENT.mineFromStatus(await w.updateStatus())
  assert.deepEqual(mine[PC], { state: 'failed', detail: '下載中斷' })
  assert.equal(remoteUpdateView(mine, PC, true).title, '下載中斷')
})

test('#6696 實跑：新函式只有 service_role 能呼叫；回復後函式、欄位、權限都和套用前一樣，舊的回報照常', { skip }, async () => {
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const shape = async db => ({
    schema: (await db.query(snapshot)).rows[0].snapshot,
    acl: (await db.query("select p.oid::regprocedure::text f, p.proacl::text[] acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay') order by 1")).rows.map(r => [r.f, [...(r.acl ?? ['預設'])].sort()]),
  })
  const [was, now, back] = [await world({ stage: 'prev' }), await world(), await world({ stage: 'down' })]
  assert.deepEqual(await shape(back.db), await shape(was.db))
  const allowed = async (role, f) => now.one('has_function_privilege($1, $2, $3)', [role, f, 'execute'])
  for (const [name, { sig }] of Object.entries(FNS)) {
    assert.equal(await allowed('service_role', `public.${name}(${sig})`), true, name)
    for (const role of ['anon', 'authenticated']) assert.equal(await allowed(role, `public.${name}(${sig})`), false, `${role} ${name}`)
  }
  for (const role of ['anon', 'authenticated']) assert.equal(await allowed(role, 'relay.result_code_ok(text, jsonb)'), false, role)
  await back.askSetup()
  await back.takeSetup()
  assert.equal((await back.setupResult({ ok: false, detail: '舊的', replaced: '重裝' })).status, 200)
  assert.deepEqual(without(await back.setup()), { state: 'failed', detail: '舊的', replaced: '重裝' })
  await back.askUpdate()
  await back.takeUpdate()
  assert.equal((await back.updateResult({ ok: false, detail: '舊的' })).status, 200)
  assert.deepEqual(without(await back.update()), { state: 'failed', detail: '舊的' })
})
