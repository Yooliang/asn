import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261225012000_console_roles.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles().filter(f => f <= F)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '11111111-1111-4111-8111-111111111111', PLAIN = '22222222-2222-4222-8222-222222222222'
const OPS = '33333333-3333-4333-8333-333333333333', SUPPORT = '44444444-4444-4444-8444-444444444444'
const TABLES = ['console_roles', 'console_actions', 'console_log']
const REFUSED = { error: 'no_permission' }

const SAMPLE = `create table relay.sample_items(id text primary key, name text not null);
  insert into relay.sample_items values ('s1', '舊名');
  create function relay.console_do_sample_rename(p_user uuid, p_args jsonb) returns jsonb language plpgsql set search_path to '' as $f$
  declare v_old text;
  begin
    select name into v_old from relay.sample_items where id = p_args->>'id' for update;
    update relay.sample_items set name = p_args->>'name' where id = p_args->>'id';
    if v_old is null then return jsonb_build_object('error', 'not_found'); end if;
    if p_args->>'name' = 'taken' then return jsonb_build_object('error', 'name_taken'); end if;
    if p_args->>'name' = 'silent' then return jsonb_build_object('result', 1); end if;
    return jsonb_build_object('target', p_args->>'id', 'before', jsonb_build_object('name', v_old), 'after', jsonb_build_object('name', p_args->>'name'), 'result', 'done');
  end $f$;
  insert into relay.console_actions values ('sample_rename', '{owner,ops}', true);`

const mine = files.filter(f => f <= F)

async function boot(upto = mine) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of upto) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${PLAIN}', 'b@x.y'), ('${OPS}', 'c@x.y'), ('${SUPPORT}', 'd@x.y');`)
  return db
}
async function seeded() {
  const db = await boot()
  await db.exec(`insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops'), ('${SUPPORT}', 'support'); ${SAMPLE}`)
  return db
}
const act = async (db, user, action, args = {}) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, action, JSON.stringify(args)])).rows[0].r
const rows = async (db, sql) => (await db.query(sql)).rows
const name = async db => (await rows(db, `select name from relay.sample_items where id = 's1'`))[0].name
const logs = db => rows(db, 'select user_id, action, target, before, after from relay.console_log order by id')

test('#7393 靜態：版本號不撞、單一交易、沒有放任何真的帳號；回復檔有紀錄或角色時留著那兩張表', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)/)
  }
  assert.doesNotMatch(mig, /[0-9a-f]{8}-[0-9a-f]{4}-|@/)
  assert.doesNotMatch(mig, /insert into relay\.console_roles/)
})

test('#7393 沒登入、一般帳號、角色不夠、不存在的動作：回同一句，資料和紀錄都沒有變', { skip }, async () => {
  const db = await seeded()
  for (const user of [null, PLAIN, SUPPORT]) assert.deepEqual(await act(db, user, 'sample_rename', { id: 's1', name: '新名' }), REFUSED, String(user))
  for (const user of [PLAIN, null]) for (const { action } of await rows(db, 'select action from relay.console_actions')) assert.deepEqual(await act(db, user, action), REFUSED, action)
  for (const user of [OPS, SUPPORT]) assert.deepEqual(await act(db, user, 'log_list'), REFUSED)
  for (const action of ['nope', '', null, 'me; drop table relay.console_log']) assert.deepEqual(await act(db, OWNER, action), REFUSED)
  assert.equal(await name(db), '舊名')
  assert.deepEqual(await logs(db), [])
})

test('#7393 做一個動作就多一筆紀錄，寫得出誰、哪一筆、改前改後；沒做成的不留資料也不留紀錄', { skip }, async () => {
  const db = await seeded()
  assert.deepEqual(await act(db, OPS, 'sample_rename', { id: 's1', name: '新名' }), { ok: true, result: 'done' })
  assert.equal(await name(db), '新名')
  const one = { user_id: OPS, action: 'sample_rename', target: 's1', before: { name: '舊名' }, after: { name: '新名' } }
  assert.deepEqual(await logs(db), [one])
  assert.deepEqual(await act(db, OWNER, 'sample_rename', { id: 's1', name: 'taken' }), { error: 'name_taken' })
  assert.deepEqual(await act(db, OWNER, 'sample_rename', { id: 'zz', name: 'x' }), { error: 'not_found' })
  assert.deepEqual(await act(db, OWNER, 'sample_rename', [1]), { error: 'bad_request' })
  await assert.rejects(act(db, OWNER, 'sample_rename', { id: 's1', name: 'silent' }), /returned no target/)
  assert.equal(await name(db), '新名')
  assert.deepEqual(await logs(db), [one])
})

test('#7393 標成只讀的動作改不了資料，不會偷偷改了卻沒有紀錄', { skip }, async () => {
  const db = await seeded()
  await db.exec(`update relay.console_actions set writes = false where action = 'sample_rename'`)
  await assert.rejects(act(db, OWNER, 'sample_rename', { id: 's1', name: '新名' }), /read-only transaction/)
  assert.equal(await name(db), '舊名')
  await db.exec(`update relay.sample_items set name = '之後照常能寫' where id = 's1'`)
})

test('#7393 紀錄只能新增：改、刪、清空都被擋，帳號刪掉紀錄還在', { skip }, async () => {
  const db = await seeded()
  await act(db, OPS, 'sample_rename', { id: 's1', name: '新名' })
  for (const sql of [`update relay.console_log set action = 'x'`, 'delete from relay.console_log', 'truncate relay.console_log']) await assert.rejects(db.exec(sql), /append only/, sql)
  await db.exec(`delete from auth.users where id = '${OPS}'`)
  assert.equal((await logs(db)).length, 1)
  assert.deepEqual(await act(db, OPS, 'me'), REFUSED)
})

test('#7393 me 只回自己的角色和做得到的動作；log_list 由新到舊、一頁 50 筆、能接著往前翻', { skip }, async () => {
  const db = await seeded()
  await db.exec(`insert into relay.tenants(id, owner_user, owner_name) values ('aaaaaaaa-0000-0000-0000-000000000001', '${OPS}', '阿明')`)
  assert.deepEqual((await act(db, OPS, 'me')).result, { roles: ['ops'], actions: ['me', 'sample_rename'] })
  assert.deepEqual((await act(db, OWNER, 'me')).result, { roles: ['owner'], actions: ['log_list', 'me', 'sample_rename'] })
  for (let i = 0; i < 53; i++) await act(db, OPS, 'sample_rename', { id: 's1', name: 'n' + i })
  const first = (await act(db, OWNER, 'log_list')).result
  assert.equal(first.entries.length, 50)
  assert.equal(first.has_more, true)
  assert.deepEqual([first.entries[0].after.name, first.entries[0].name, first.entries[49].after.name], ['n52', '阿明', 'n3'])
  const next = (await act(db, OWNER, 'log_list', { before_id: first.entries[49].id })).result
  assert.deepEqual([next.entries.map(e => e.after.name), next.has_more], [['n2', 'n1', 'n0'], false])
  assert.deepEqual(await act(db, OWNER, 'log_list', { before_id: 'x' }), { error: 'bad_request' })
  assert.equal((await logs(db)).length, 53)
})

const strays = async db => {
  const actions = (await rows(db, 'select action from relay.console_actions')).map(r => 'console_do_' + r.action).sort()
  const fns = await rows(db, `select n.nspname as schema, p.proname as fn, p.prosecdef as definer, p.prosrc as src, p.oid::regprocedure::text as sig,
      has_function_privilege('service_role', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') as open
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay')`)
  const doers = fns.filter(f => f.fn.startsWith('console_do_'))
  const out = []
  if (JSON.stringify(doers.map(f => f.fn).sort()) !== JSON.stringify(actions)) out.push('動作清單和函式對不上：' + doers.map(f => f.fn).sort() + ' / ' + actions)
  for (const f of doers) if (f.schema !== 'relay' || f.open || f.definer || !f.sig.endsWith('(uuid,jsonb)')) out.push('動作函式能繞過入口：' + f.sig)
  for (const f of fns) if (!f.fn.startsWith('console_') && f.fn !== 'asn_relay_console' && /relay\.console_|console_do_/.test(f.src)) out.push('入口以外碰到後台：' + f.sig)
  for (const f of fns) if (f.schema === 'public' && /console/.test(f.fn) && f.fn !== 'asn_relay_console') out.push('多了一個後台入口：' + f.sig)
  return out
}

test('#7393 守門：每個管理動作都標了角色、只能從同一個入口進去；漏標或另開入口會被抓到', { skip }, async () => {
  const db = await boot(files)
  assert.deepEqual(await strays(db), [])
  const fn = (name, extra = '') => `create function ${name}(p_user uuid, p_args jsonb) returns jsonb language sql ${extra} as $f$ select '{}'::jsonb $f$;`
  const close = name => `revoke all on function ${name}(uuid, jsonb) from public, anon, authenticated, service_role;`
  await db.exec(fn('relay.console_do_unlisted') + close('relay.console_do_unlisted'))
  assert.match((await strays(db)).join('\n'), /對不上/)
  await db.exec(`insert into relay.console_actions values ('unlisted', '{owner}', false)`)
  assert.deepEqual(await strays(db), [])
  await db.exec('grant execute on function relay.console_do_unlisted(uuid, jsonb) to service_role')
  assert.match((await strays(db)).join('\n'), /能繞過入口/)
  await db.exec(close('relay.console_do_unlisted') + fn('public.asn_relay_console_two'))
  assert.match((await strays(db)).join('\n'), /多了一個後台入口/)
  await assert.rejects(db.exec(`insert into relay.console_actions values ('empty', '{}', true)`), /check constraint/)
  await assert.rejects(db.exec(`insert into relay.console_actions values ('noowner', '{ops}', true)`), /check constraint/)
})

test('#7393 三張表誰都不能直接讀寫，入口只給後台函式', { skip }, async () => {
  const db = await seeded()
  for (const role of ['anon', 'authenticated', 'service_role']) for (const t of TABLES) {
    const [r] = await rows(db, `select has_table_privilege('${role}', 'relay.${t}', 'select,insert,update,delete,truncate') as x`)
    assert.equal(r.x, false, role + ' ' + t)
  }
  for (const t of TABLES) assert.equal((await rows(db, `select relrowsecurity as x from pg_class where oid = 'relay.${t}'::regclass`))[0].x, true, t)
  for (const [role, x] of [['anon', false], ['authenticated', false], ['service_role', true]])
    assert.equal((await rows(db, `select has_function_privilege('${role}', 'public.asn_relay_console(uuid, text, jsonb)', 'execute') as x`))[0].x, x, role)
  await db.exec('set role service_role')
  assert.equal((await act(db, OWNER, 'me')).ok, true)
  await db.exec('reset role')
})

test('#7393 退回：空的時候全部拿掉；有角色和紀錄時入口關掉、那兩張表留著；再套一次照常能用', { skip }, async () => {
  const left = async db => (await rows(db, `select c.relname as n from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'relay' and c.relkind = 'r' and c.relname like 'console_%'
    union all select p.proname from pg_proc p where p.proname like '%console%' order by 1`)).map(r => r.n)
  const empty = await boot()
  await empty.exec(down)
  assert.deepEqual(await left(empty), [])
  const db = await seeded()
  await act(db, OPS, 'sample_rename', { id: 's1', name: '新名' })
  await db.exec('drop function relay.console_do_sample_rename(uuid, jsonb)')
  await db.exec(down)
  assert.deepEqual(await left(db), ['console_log', 'console_log_append_only', 'console_roles'])
  await assert.rejects(db.exec('delete from relay.console_log'), /append only/)
  await db.exec(mig)
  assert.equal((await act(db, OWNER, 'log_list')).result.entries.length, 1)
})

test('#7393 守門：Edge 只有一支檔會呼叫後台入口', () => {
  const dir = new URL('../functions/_shared/', import.meta.url)
  const srcs = [...fs.readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('_test.ts')).map(f => [f, new URL(f, dir)]), ['index.ts', new URL('../functions/relay/index.ts', import.meta.url)]]
  assert.deepEqual(srcs.filter(([, u]) => fs.readFileSync(u, 'utf8').includes('asn_relay_console')).map(([f]) => f), ['console_gate.ts'])
})
