import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261224174500_partner_op_effort.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const bare = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s*--.*$/, '')).join('\n')
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 5) + 11)
}
const OP = 'public.asn_relay_partner_op', PENDING = 'public.asn_relay_partner_op_pending'
const PREVIOUS = { [OP]: '20261208190000_node_online_rule.sql', [PENDING]: '20261130600000_partner_ops_partner_id.sql' }
const T = n => Array(n).fill('text').join(', ')
const OLD_SIG = `${OP}(text, uuid, ${T(7)})`, NEW_SIG = `${OP}(text, uuid, ${T(8)})`, PENDING_SIG = `${PENDING}(text)`
const LEVELS = ['minimal', 'ultra', 'xhigh', 'off']

test('靜態：回復檔的兩支函式除了註釋逐字＝套用前最後一版，本張之前沒有更新的一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261224174500_')).length, 1, '版本號沒撞')
  for (const [name, file] of Object.entries(PREVIOUS)) {
    assert.deepEqual(files.filter(f => f > file && f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`)), [], name)
    assert.equal(body(down, name), bare(body(read(file), name)), name)
  }
})

test('靜態：在交易內、只加一欄、先刪舊簽章、權限只給後台', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const outside = sql => sql.replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
  assert.match(outside(mig), /alter table relay\.partner_ops add column if not exists effort text check/)
  assert.doesNotMatch(outside(down), /drop column|drop table|truncate|delete from|alter table/i, '回復不刪欄')
  assert.deepEqual(outside(mig).match(/drop function[^;]*;/g), [`drop function if exists ${OLD_SIG};`])
  assert.deepEqual(outside(down).match(/drop function[^;]*;/g), [`drop function if exists ${NEW_SIG};`])
  for (const [sql, op] of [[mig, NEW_SIG], [down, OLD_SIG]]) {
    for (const s of [op, PENDING_SIG]) {
      assert.ok(sql.includes(`revoke all on function ${s} from public, anon, authenticated;`), s)
      assert.ok(sql.includes(`grant execute on function ${s} to service_role;`), s)
    }
  }
  for (const name of Object.keys(PREVIOUS)) assert.match(body(mig, name), /security definer\s+set search_path to ''/i)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()
const U = '11111111-1111-1111-1111-111111111111', TEN = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1', NAMES = ['甲', '乙', '丙', '丁', '戊', '己']

const apply = (db, f) => db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
async function world(include = f => f <= F) {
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
  for (const f of files.filter(include)) await apply(db, f)
  await db.exec(`insert into auth.users(id, email) values ('${U}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${TEN}', '${U}', '擁有者');`)
  for (const [id, launcher] of [[PH, null], [PC, '{"profiles":[{"id":"claude"}]}']]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, last_seen_at, launcher)
      values ($1, $1, $2, $3, 'member', $4, $5, 'active', '電腦', now(), $6::jsonb)`, [id, 'k-' + id, 'bell-' + id, TEN, U, launcher])
  }
  for (const n of NAMES) await db.query(`insert into relay.roster(node, name, engine) values ($1, $2, 'claude')`, [PC, n])
  const q = async (t, a) => (await db.query(t, a)).rows
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    return (await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k])))[0].r
  }
  const op = (name, { model = null, op: action = 'model', ...rest } = {}) => call('asn_relay_partner_op', {
    p_actor: PH, p_signed_user: U, p_node: PC, p_name: name, p_op: action, p_new_name: null, p_model: model, p_note: null, ...rest,
  })
  const pending = () => call('asn_relay_partner_op_pending', { p_node: PC })
  return { db, q, op, pending }
}

test('實跑：模型、思考強度可以一起或只帶一個，存進操作、電腦取走時拿得到', { skip }, async () => {
  const w = await world()
  const sent = [['甲', { model: 'opus', p_effort: 'high' }], ['乙', { p_effort: 'max' }], ['丙', { model: 'opus' }]]
  for (const [name, o] of sent) assert.ok((await w.op(name, o)).id, name)
  const got = Object.fromEntries((await w.pending()).map(o => [o.name, [o.model, o.effort]]))
  assert.deepEqual(got, { 甲: ['opus', 'high'], 乙: [null, 'max'], 丙: ['opus', null] })
})

test('實跑：格式不對、兩個都沒帶都擋下，不寫操作；別的動作帶了也不存', { skip }, async () => {
  const w = await world()
  for (const bad of ['x'.repeat(17), 'HIGH', '', ' high', 'a;b']) assert.deepEqual(await w.op('甲', { model: 'opus', p_effort: bad }), { error: 'bad_effort' }, `「${bad}」`)
  assert.deepEqual(await w.op('甲'), { error: 'bad_model' })
  assert.deepEqual(await w.op('甲', { model: 'bad model', p_effort: 'high' }), { error: 'bad_model' })
  assert.equal((await w.q('select count(*)::int n from relay.partner_ops'))[0].n, 0)
  assert.ok((await w.op('甲', { op: 'close', p_effort: 'high' })).id)
  assert.equal((await w.q('select effort from relay.partner_ops'))[0].effort, null)
  for (const [i, level] of LEVELS.entries()) assert.ok((await w.op(NAMES[i + 1], { p_effort: level })).id, level)
  await assert.rejects(w.q(`update relay.partner_ops set effort = 'a b'`), /check constraint/)
})

test('實跑：舊後台函式只送 9 個參數，回應跟套用前一樣', { skip }, async () => {
  const run = async w => {
    const out = []
    for (const [name, o] of [['甲', { model: 'opus' }], ['甲', { model: 'opus' }], ['乙', {}], ['丙', { op: 'close' }], ['沒這位', { model: 'opus' }]]) {
      const r = await w.op(name, { ...o, p_partner_id: null })
      out.push(r.id ? { ...r, id: 'ID' } : r)
    }
    return { out, pending: (await w.pending()).map(({ id: _i, created_at: _c, effort: _e, ...rest }) => rest) }
  }
  const before = await run(await world(f => f < F))
  assert.equal(before.pending.length, 2, '比對的內容真的有成功的操作')
  assert.deepEqual(await run(await world()), before)
})

test('實跑：回復後變回 9 個參數，欄位留著；再套一次又能用', { skip }, async () => {
  const w = await world()
  assert.ok((await w.op('甲', { p_effort: 'high' })).id)
  const args = async () => (await w.q(`select pronargs::int n from pg_proc where proname = 'asn_relay_partner_op'`)).map(r => r.n)
  await w.db.exec(down)
  assert.deepEqual(await args(), [9])
  assert.deepEqual(await w.op('乙'), { error: 'bad_model' })
  assert.deepEqual((await w.pending()).map(o => 'effort' in o), [false])
  assert.equal((await w.q('select effort from relay.partner_ops'))[0].effort, 'high')
  await apply(w.db, F)
  assert.deepEqual(await args(), [10])
  assert.ok((await w.op('乙', { p_effort: 'low' })).id)
})

test('實跑：三個對外角色都不能直接叫，只有後台能叫', { skip }, async () => {
  const w = await world()
  for (const sig of [NEW_SIG, PENDING_SIG]) {
    const can = (await w.q(`select r, has_function_privilege(r, $1, 'execute') ok from unnest(array['anon', 'authenticated', 'service_role']) r`, [sig]))
    assert.deepEqual(can.map(c => c.ok), [false, false, true], sig)
  }
})
