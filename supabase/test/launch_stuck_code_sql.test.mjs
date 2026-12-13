import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { handleNodeLaunchAction, listLaunchers } from '../functions/_shared/launch.ts'

closeAtEnd()
const F = '20261215030000_launch_stuck_code.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const up = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const SIX = 'public.asn_relay_launch_result(text, uuid, text, text, text, text)'
const FIVE = 'public.asn_relay_launch_result(text, uuid, text, text, text)'

test('#3786 靜態：版本號沒撞、排在既有後面；新函式只開給 service_role；回復檔拿掉新函式與欄位', () => {
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1)
  assert.ok(files.at(-1) >= F, '排在既有 migration 後面')
  assert.ok(up.includes(`revoke all on function ${SIX} from public, anon, authenticated;`))
  assert.ok(up.includes(`grant execute on function ${SIX} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIX};`))
  assert.ok(down.includes('drop column if exists stuck_code;'))
  assert.ok(down.includes(`grant execute on function ${FIVE} to service_role;`))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const L1 = 'bbbbbbbb-0000-0000-0000-000000000001', L2 = 'bbbbbbbb-0000-0000-0000-000000000002', L3 = 'bbbbbbbb-0000-0000-0000-000000000003'

async function boot({ apply = true } = {}) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`)
  for (const f of files.filter(f => f < F)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('P1', '擁有者的電腦', 'k1', 'bell-p1', 'owner', '${T1}', '${U1}', 'active', '電腦'),
      ('W1', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('P2', '別人的電腦', 'k3', 'bell-p2', 'owner', '${T2}', '${U2}', 'active', '電腦');
    insert into relay.launches(id, requested_by, node, profile, name, cwd, tenant_id, status, taken_at) values
      ('${L1}', 'P1', 'W1', 'claude', 'one', 'C:/x', '${T1}', 'taken', now()),
      ('${L2}', 'P1', 'W1', 'claude', 'two', 'C:/x', '${T1}', 'taken', now()),
      ('${L3}', 'P1', 'W1', 'claude', 'three', 'C:/x', '${T1}', 'taken', now());`)
  if (apply) await db.exec(up)
  return db
}
const q = async (db, s, a = []) => (await db.query(s, a)).rows
const call = (db, fn, args) => {
  const keys = Object.keys(args)
  return q(db, `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k])).then(r => r[0].r)
}
const row = async (db, id) => (await q(db, 'select status, detail, model_used, stuck_code from relay.launches where id = $1', [id]))[0]
const seen = async (db, actor = 'P1') => (await call(db, 'asn_relay_launchers', { p_actor: actor, p_ids: null })).launches
const base = id => ({ p_node: 'W1', p_id: id, p_status: 'unconfirmed', p_detail: '卡住了' })

test('#3786 實跑：六參數版帶代號，launchers 讀得到；不帶時是 null', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L1), p_model_used: null, p_stuck_code: 'trust' }), { ok: true })
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L2), p_model_used: null }), { ok: true })
  const list = await seen(db)
  assert.equal(list.find(l => l.id === L1).stuck_code, 'trust')
  assert.equal(list.find(l => l.id === L2).stuck_code, null)
  assert.ok(list.every(l => 'stuck_code' in l), '每一列都有這個鍵')
})

test('#3786 實跑：舊簽章照常——四參數與五參數（命名）呼叫都成功，五參數仍存型號，代號為 null', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L1), p_status: 'ok' }), { ok: true })
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L2), p_status: 'ok', p_model_used: 'opus[1m]' }), { ok: true })
  assert.equal((await row(db, L1)).stuck_code, null)
  const r2 = await row(db, L2)
  assert.deepEqual([r2.status, r2.model_used, r2.stuck_code], ['ok', 'opus[1m]', null])
  const pos = await q(db, `select public.asn_relay_launch_result('W1', $1, 'ok', 'd', null) r`, [L3])
  assert.deepEqual(pos[0].r, { ok: true })
})

test('#3786 實跑：格式不合的代號（大寫、空白、太長、分號、開頭數字、空字串）函式丟掉、結果照收；資料表約束擋直接寫入', { skip }, async () => {
  const db = await boot()
  const bad = ['Trust', 'a b', 'x'.repeat(33), 'a;b', '1abc', '', 'a-b', '中文', "a'b"]
  for (const code of bad) {
    await q(db, `update relay.launches set status = 'taken', stuck_code = null where id = $1`, [L1])
    assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L1), p_model_used: null, p_stuck_code: code }), { ok: true }, JSON.stringify(code))
    assert.deepEqual([(await row(db, L1)).status, (await row(db, L1)).stuck_code], ['unconfirmed', null], JSON.stringify(code))
    await assert.rejects(q(db, 'update relay.launches set stuck_code = $2 where id = $1', [L1, code]), /launches_stuck_code_check/, JSON.stringify(code))
  }
  for (const code of ['a', 'x'.repeat(32), 'bypass_warning', 'read_failed', 'no_window']) {
    await call(db, 'asn_relay_launch_result', { ...base(L1), p_model_used: null, p_stuck_code: code })
    assert.equal((await row(db, L1)).stuck_code, code)
  }
})

test('#3786 實跑：只有停在 unconfirmed 才回代號；後來變 ok 或 failed 就不再回；再次回報會換掉代號', { skip }, async () => {
  const db = await boot()
  await call(db, 'asn_relay_launch_result', { ...base(L1), p_model_used: null, p_stuck_code: 'trust' })
  await call(db, 'asn_relay_launch_result', { ...base(L1), p_model_used: null, p_stuck_code: 'login' })
  assert.equal((await seen(db)).find(l => l.id === L1).stuck_code, 'login')
  await q(db, `update relay.launches set status = 'ok' where id = $1`, [L1])
  assert.equal((await seen(db)).find(l => l.id === L1).stuck_code, null)
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L1), p_status: 'ok', p_stuck_code: 'x', p_model_used: null }), { error: 'not_found' })
})

test('#3786 實跑：別的租戶的 launchers 看不到這一筆；別的節點回報這一筆也不動', { skip }, async () => {
  const db = await boot()
  await call(db, 'asn_relay_launch_result', { ...base(L1), p_model_used: null, p_stuck_code: 'trust' })
  assert.deepEqual((await seen(db, 'P2')).filter(l => l.id === L1), [])
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { ...base(L2), p_node: 'P2', p_model_used: null, p_stuck_code: 'trust' }), { error: 'not_found' })
  assert.equal((await row(db, L2)).stuck_code, null)
})

const snap = async db => ({
  fns: await q(db, `select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) def, p.proacl::text acl, p.prosecdef sd, p.proconfig cfg, pg_get_userbyid(p.proowner) owner
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay') order by 1`),
  cons: await q(db, `select conname, pg_get_constraintdef(oid) def from pg_constraint where conrelid = 'relay.launches'::regclass order by 1`),
  cols: await q(db, `select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'relay' and table_name = 'launches' order by ordinal_position`),
})

test('#3786 實跑：新函式與 launchers 的權限、擁有者、安全模式、搜尋路徑與前一版相同；本體只差代號那幾行', { skip }, async () => {
  const before = await snap(await boot({ apply: false }))
  const after = await snap(await boot())
  const pick = (s, sig) => s.fns.find(f => f.sig.replace(/^public\./, '') === sig.replace(/^public\./, ''))
  const L = 'public.asn_relay_launchers(text,uuid[],uuid)'
  const old5 = pick(before, 'public.asn_relay_launch_result(text,uuid,text,text,text)')
  const new6 = pick(after, 'public.asn_relay_launch_result(text,uuid,text,text,text,text)')
  assert.ok(old5 && new6)
  assert.equal(pick(after, 'public.asn_relay_launch_result(text,uuid,text,text,text)'), undefined, '五參數版已換成六參數版，沒有並存（並存會讓五參數呼叫不明確）')
  for (const k of ['acl', 'sd', 'cfg', 'owner']) assert.deepEqual(new6[k], old5[k], k)
  assert.match(new6.acl, /service_role=X/)
  assert.doesNotMatch(new6.acl, /anon=|authenticated=/)
  const ol = pick(before, L), nl = pick(after, L)
  for (const k of ['acl', 'sd', 'cfg', 'owner']) assert.deepEqual(nl[k], ol[k], k)
  const lines = d => d.split('\n')
  const added = lines(nl.def).filter(l => !lines(ol.def).includes(l))
  assert.equal(added.length, 1)
  assert.match(added[0], /'stuck_code', case when l\.status = 'unconfirmed' then l\.stuck_code end/)
  assert.deepEqual(lines(ol.def).filter(l => !lines(nl.def).includes(l)).length, 1)
  const other = f => !f.sig.includes('asn_relay_launchers(') && !f.sig.includes('asn_relay_launch_result(')
  assert.deepEqual(after.fns.filter(other), before.fns.filter(other), '其餘函式一個字都沒動')
})

test('#3786 實跑：回復檔跑完，函式（本體、權限、擁有者）、欄位、約束全回到套用前；再套一次與第一次相同', { skip }, async () => {
  const db = await boot({ apply: false })
  const s0 = await snap(db)
  await db.exec(up)
  const s1 = await snap(db)
  assert.notDeepEqual(s1, s0)
  assert.ok(s1.cols.map(c => c.column_name).includes('stuck_code'))
  await db.exec(down)
  assert.deepEqual(await snap(db), s0)
  await db.exec(up)
  assert.deepEqual(await snap(db), s1)
})

const edgeDeps = (db, log = []) => ({
  rpc: async (fn, args) => {
    log.push({ fn, args })
    try { return { data: await call(db, fn, args), error: null } } catch (e) { return { data: null, error: e } }
  },
  ring: async () => {},
})
const result = (db, id, extra, log) => handleNodeLaunchAction(edgeDeps(db, log), { id: 'W1' }, 'launch_result', { id, status: 'unconfirmed', detail: '卡住了', ...extra })

test('#3786 實跑：Edge 轉送合格代號；格式不合只丟欄位、整筆成功；沒帶時呼叫形狀與以前相同', { skip }, async () => {
  const db = await boot()
  const log = []
  assert.deepEqual(await result(db, L1, { stuck_code: 'bypass_warning' }, log), { status: 200, body: { ok: true } })
  assert.deepEqual(log[0].args, { p_node: 'W1', p_id: L1, p_status: 'unconfirmed', p_detail: '卡住了', p_model_used: null, p_stuck_code: 'bypass_warning' })
  assert.equal((await row(db, L1)).stuck_code, 'bypass_warning')
  const withModel = []
  await result(db, L1, { stuck_code: 'trust', model_used: 'opus[1m]' }, withModel)
  assert.deepEqual([withModel[0].args.p_model_used, withModel[0].args.p_stuck_code], ['opus[1m]', 'trust'])
  for (const bad of ['Trust', 'a b', 'x'.repeat(33), 'a;b', 5, null, {}, ['trust']]) {
    const l = []
    assert.deepEqual(await result(db, L1, { stuck_code: bad }, l), { status: 200, body: { ok: true } }, JSON.stringify(bad))
    assert.deepEqual(Object.keys(l[0].args).sort(), ['p_detail', 'p_id', 'p_node', 'p_status'], JSON.stringify(bad))
    assert.equal((await row(db, L1)).status, 'unconfirmed')
  }
  const old = []
  await result(db, L2, {}, old)
  assert.deepEqual(old[0].args, { p_node: 'W1', p_id: L2, p_status: 'unconfirmed', p_detail: '卡住了' })
  const oldModel = []
  await result(db, L3, { model_used: 'opus' }, oldModel)
  assert.deepEqual(oldModel[0].args, { p_node: 'W1', p_id: L3, p_status: 'unconfirmed', p_detail: '卡住了', p_model_used: 'opus' })
})

test('#3786 實跑：Edge 的 launchers 回應每列都含 stuck_code（沒有就是 null），帶代號的那列讀得到', { skip }, async () => {
  const db = await boot()
  await result(db, L1, { stuck_code: 'usage_limit' })
  const r = await handleNodeLaunchAction(edgeDeps(db), { id: 'P1' }, 'launchers', {})
  assert.equal(r.status, 200)
  assert.equal(r.body.launches.length, 3)
  assert.ok(r.body.launches.every(l => 'stuck_code' in l))
  assert.deepEqual(r.body.launches.map(l => [l.id, l.stuck_code]).sort(), [[L1, 'usage_limit'], [L2, null], [L3, null]])
  const byIds = await listLaunchers(edgeDeps(db), 'P1', [L1])
  assert.equal(byIds.body.launches[0].stuck_code, 'usage_limit')
})

closeAtEnd()
