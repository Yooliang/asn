import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { handleNodeLaunchAction, LAUNCH_ACTIONS } from '../functions/_shared/launch.ts'

closeAtEnd()
const F = '20261215090000_launch_cancel.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const up = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const FNS = ['public.asn_relay_launch_cancel(text, uuid, uuid)', 'public.asn_relay_launch_cancels_pending(text)', 'public.asn_relay_launch_cancel_result(text, uuid, text, text)']

test('#3891 靜態：版本號沒撞、排在既有後面；新函式只開給 service_role；回復檔拿掉新函式與欄位', () => {
  assert.equal(files.filter(f => f.startsWith(F.split('_')[0] + '_')).length, 1)
  assert.ok(files.at(-1) >= F, '排在既有 migration 後面')
  for (const fn of FNS) {
    assert.ok(up.includes(`revoke all on function ${fn} from public, anon, authenticated;`), fn)
    assert.ok(up.includes(`grant execute on function ${fn} to service_role;`), fn)
    assert.ok(down.includes(`drop function if exists ${fn};`), fn)
  }
  for (const c of ['cancel_status', 'cancel_by', 'cancel_at', 'cancel_taken_at', 'cancel_outcome', 'cancel_detail']) assert.ok(down.includes(`drop column if exists ${c};`), c)
  assert.ok(!/^\s*--/m.test(up) && !/^\s*--/m.test(down), '不寫註釋')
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
const row = async (db, id) => (await q(db, 'select status, detail, cancel_status, cancel_by, cancel_outcome, cancel_detail from relay.launches where id = $1', [id]))[0]
const seen = async (db, actor = 'P1') => (await call(db, 'asn_relay_launchers', { p_actor: actor, p_ids: null })).launches
const cancel = (db, id, actor = 'P1', extra = {}) => call(db, 'asn_relay_launch_cancel', { p_actor: actor, p_id: id, ...extra })
const pending = (db, node = 'W1') => call(db, 'asn_relay_launch_cancels_pending', { p_node: node })
const finish = (db, id, outcome, detail = '細節', node = 'W1') => call(db, 'asn_relay_launch_cancel_result', { p_node: node, p_id: id, p_outcome: outcome, p_detail: detail })

test('#3891 實跑：同帳號的 owner 節點可以要求取消；回目前狀態與那台電腦的門鈴；launchers 讀得到三個取消欄位', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await cancel(db, L1), { ok: true, cancel_status: 'pending', bell_topic: 'bell-w1' })
  assert.deepEqual((await row(db, L1)).cancel_by, 'P1')
  const list = await seen(db)
  assert.deepEqual(list.find(l => l.id === L1).cancel_status, 'pending')
  assert.equal(list.find(l => l.id === L2).cancel_status, null)
  assert.ok(list.every(l => 'cancel_status' in l && 'cancel_outcome' in l && 'cancel_detail' in l))
})

test('#3891 實跑：帳號檢查在後台——別人的節點、沒簽章的成員節點、別的租戶的開窗請求都不行；本人簽章的成員節點可以', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await cancel(db, L1, 'P2'), { error: 'not_found' }, '別的帳號的 owner 節點看不到這一筆')
  assert.deepEqual(await cancel(db, L1, 'W1'), { error: 'forbidden' }, '成員節點沒簽章')
  assert.deepEqual(await cancel(db, L1, 'W1', { p_signed_user: U2 }), { error: 'forbidden' }, '簽章是別人')
  assert.deepEqual(await cancel(db, L1, 'NOPE'), { error: 'forbidden' })
  assert.equal((await row(db, L1)).cancel_status, null)
  assert.equal((await cancel(db, L1, 'W1', { p_signed_user: U1 })).cancel_status, 'pending')
})

test('#3891 實跑：同一筆重複要求去重（原樣回目前狀態、不重算）；一小時最多 20 次；超過一天的不受理', { skip }, async () => {
  const db = await boot()
  await cancel(db, L1)
  const at = (await q(db, 'select cancel_at from relay.launches where id = $1', [L1]))[0].cancel_at
  assert.deepEqual(await cancel(db, L1), { ok: true, cancel_status: 'pending', cancel_outcome: null, cancel_detail: null })
  assert.deepEqual((await q(db, 'select cancel_at from relay.launches where id = $1', [L1]))[0].cancel_at, at)
  for (let i = 0; i < 19; i++) {
    const id = `cccccccc-0000-0000-0000-${String(i).padStart(12, '0')}`
    await q(db, `insert into relay.launches(id, requested_by, node, profile, name, cwd, tenant_id, status) values ($1, 'P1', 'W1', 'claude', $2, 'C:/x', $3, 'taken')`, [id, `n${i}`, T1])
    assert.equal((await cancel(db, id)).ok, true, String(i))
  }
  assert.deepEqual(await cancel(db, L2), { error: 'rate_limited' })
  assert.equal((await row(db, L2)).cancel_status, null)
  await q(db, `update relay.launches set cancel_by = null, cancel_at = null`)
  await q(db, `update relay.launches set created_at = now() - interval '2 days' where id = $1`, [L3])
  assert.deepEqual(await cancel(db, L3), { error: 'not_found' })
})

test('#3891 實跑：還沒被電腦取走的開窗請求，取消直接作廢、當下就是已經不在了', { skip }, async () => {
  const db = await boot()
  await q(db, `update relay.launches set status = 'pending', taken_at = null where id = $1`, [L1])
  const r = await cancel(db, L1)
  assert.deepEqual([r.cancel_status, r.cancel_outcome, r.cancel_detail], ['done', 'gone', '已經不在了'])
  const l = await row(db, L1)
  assert.deepEqual([l.status, l.cancel_status], ['failed', 'done'])
  assert.deepEqual(await pending(db), [])
})

test('#3891 實跑：電腦只取得到自己節點、待處理的取消；取走後不再重送；每筆只有編號與發起者', { skip }, async () => {
  const db = await boot()
  await cancel(db, L1)
  assert.deepEqual(await pending(db, 'P2'), [])
  assert.deepEqual(await pending(db, 'P1'), [])
  assert.deepEqual(await pending(db), [{ id: L1, requested_by: 'P1' }])
  assert.deepEqual(await pending(db), [])
  assert.equal((await row(db, L1)).cancel_status, 'taken')
})

test('#3891 實跑：取走後 2 分鐘沒有結果，記成拒絕與白話原因；之後電腦補結果不再收', { skip }, async () => {
  const db = await boot()
  await cancel(db, L1)
  await pending(db)
  await q(db, `update relay.launches set cancel_taken_at = now() - interval '3 minutes' where id = $1`, [L1])
  assert.deepEqual(await pending(db), [])
  const l = await row(db, L1)
  assert.deepEqual([l.cancel_status, l.cancel_outcome], ['done', 'refused'])
  assert.match(l.cancel_detail, /沒有回應/)
  assert.deepEqual(await finish(db, L1, 'closed'), { error: 'not_found' })
})

test('#3891 實跑：結果——closed／gone 會把還沒結束的開窗請求結成 failed（同名可重開）；refused 不動開窗狀態；別的節點、沒取走的、格式不對都不收', { skip }, async () => {
  const db = await boot()
  for (const id of [L1, L2, L3]) await cancel(db, id)
  assert.deepEqual(await finish(db, L1, 'closed'), { error: 'not_found' }, '還沒取走')
  await pending(db)
  assert.deepEqual(await finish(db, L1, 'closed', '細節', 'P2'), { error: 'not_found' })
  assert.deepEqual(await finish(db, L1, 'dropped'), { error: 'bad_request' })
  assert.deepEqual(await finish(db, L1, 'closed', '已取消'), { ok: true })
  assert.deepEqual(await finish(db, L2, 'gone', '已經不在了'), { ok: true })
  assert.deepEqual(await finish(db, L3, 'refused', '有對話紀錄，不能關'), { ok: true })
  const [a, b, c] = [await row(db, L1), await row(db, L2), await row(db, L3)]
  assert.deepEqual([a.status, a.detail, a.cancel_status, a.cancel_outcome], ['failed', '已取消', 'done', 'closed'])
  assert.deepEqual([b.status, b.cancel_outcome], ['failed', 'gone'])
  assert.deepEqual([c.status, c.cancel_outcome, c.cancel_detail], ['taken', 'refused', '有對話紀錄，不能關'])
  assert.deepEqual(await finish(db, L1, 'gone'), { error: 'not_found' }, '同一筆只收一次')
  const list = await seen(db)
  assert.deepEqual(list.find(l => l.id === L3).cancel_outcome, 'refused')
  assert.equal(list.find(l => l.id === L3).cancel_detail, '有對話紀錄，不能關')
})

test('#3891 實跑：已經 ok 的開窗請求，取消結果 closed 也不會把它改成 failed', { skip }, async () => {
  const db = await boot()
  await cancel(db, L1)
  await pending(db)
  await q(db, `update relay.launches set status = 'ok' where id = $1`, [L1])
  await finish(db, L1, 'gone')
  assert.equal((await row(db, L1)).status, 'ok')
})

test('#3891 實跑：舊簽章照常——launch_pending、launch_result 原樣；沒人要求取消時所有回應與以前相同', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await call(db, 'asn_relay_launch_pending', { p_node: 'W1' }), [])
  assert.deepEqual(await call(db, 'asn_relay_launch_result', { p_node: 'W1', p_id: L1, p_status: 'ok', p_detail: 'd' }), { ok: true })
  assert.deepEqual(await pending(db), [])
})

const snap = async db => ({
  fns: await q(db, `select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) def, p.proacl::text acl, p.prosecdef sd, p.proconfig cfg, pg_get_userbyid(p.proowner) owner
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay') order by 1`),
  cons: await q(db, `select conname, pg_get_constraintdef(oid) def from pg_constraint where conrelid = 'relay.launches'::regclass order by 1`),
  cols: await q(db, `select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'relay' and table_name = 'launches' order by ordinal_position`),
})

test('#3891 實跑：新函式只開給 service_role、安全模式與搜尋路徑同前；launchers 只多取消三欄；其餘函式一個字都沒動', { skip }, async () => {
  const before = await snap(await boot({ apply: false }))
  const after = await snap(await boot())
  const pick = (s, sig) => s.fns.find(f => f.sig.replace(/^public\./, '') === sig.replace(/^public\./, ''))
  for (const sig of ['asn_relay_launch_cancel(text,uuid,uuid)', 'asn_relay_launch_cancels_pending(text)', 'asn_relay_launch_cancel_result(text,uuid,text,text)']) {
    const f = pick(after, sig)
    assert.ok(f, sig)
    assert.match(f.acl, /service_role=X/)
    assert.doesNotMatch(f.acl, /anon=|authenticated=/)
    assert.equal(f.sd, true)
    assert.deepEqual(f.cfg, ['search_path=""'])
  }
  const L = 'public.asn_relay_launchers(text,uuid[],uuid)'
  const ol = pick(before, L), nl = pick(after, L)
  for (const k of ['acl', 'sd', 'cfg', 'owner']) assert.deepEqual(nl[k], ol[k], k)
  const lines = d => d.split('\n')
  const added = lines(nl.def).filter(l => !lines(ol.def).includes(l))
  assert.equal(added.length, 2)
  assert.match(added[1], /'cancel_status', l\.cancel_status, 'cancel_outcome', l\.cancel_outcome, 'cancel_detail', l\.cancel_detail/)
  const keep = f => !f.sig.includes('asn_relay_launchers(') && !f.sig.includes('asn_relay_launch_cancel')
  assert.deepEqual(after.fns.filter(keep), before.fns.filter(keep))
})

test('#3891 實跑：回復檔跑完，函式、欄位、約束全回到套用前；再套一次與第一次相同', { skip }, async () => {
  const db = await boot({ apply: false })
  const s0 = await snap(db)
  await db.exec(up)
  const s1 = await snap(db)
  assert.notDeepEqual(s1, s0)
  assert.ok(s1.cols.map(c => c.column_name).includes('cancel_status'))
  await db.exec(down)
  assert.deepEqual(await snap(db), s0)
  await db.exec(up)
  assert.deepEqual(await snap(db), s1)
})

const edgeDeps = (db, log = [], rings = []) => ({
  rpc: async (fn, args) => {
    log.push({ fn, args })
    try { return { data: await call(db, fn, args), error: null } } catch (e) { return { data: null, error: e } }
  },
  ring: async topic => { rings.push(topic) },
})

test('#3891 實跑：Edge——launch_pending 有取消才帶 cancels；沒有時回應形狀與以前相同；新 Edge 配舊資料庫不壞', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await handleNodeLaunchAction(edgeDeps(db), { id: 'W1' }, 'launch_pending', {}), { status: 200, body: { launches: [] } })
  await cancel(db, L1)
  assert.deepEqual(await handleNodeLaunchAction(edgeDeps(db), { id: 'W1' }, 'launch_pending', {}), { status: 200, body: { launches: [], cancels: [{ id: L1, requested_by: 'P1' }] } })
  const old = await boot({ apply: false })
  assert.deepEqual(await handleNodeLaunchAction(edgeDeps(old), { id: 'W1' }, 'launch_pending', {}), { status: 200, body: { launches: [] } })
})

test('#3891 實跑：Edge——launch_cancel 驗編號、轉簽章、只在新要求時敲門鈴、不洩出門鈴欄位；launch_cancel_result 驗結果值', { skip }, async () => {
  const db = await boot()
  const rings = [], log = []
  const bad400 = async (id, action, p) => { const r = await handleNodeLaunchAction(edgeDeps(db, log, rings), { id }, action, p); return [r.status, r.body.error] }
  assert.deepEqual(await bad400('P1', 'launch_cancel', { id: 'x' }), [400, 'bad_request'])
  assert.deepEqual(log, [])
  assert.deepEqual(await handleNodeLaunchAction(edgeDeps(db, log, rings), { id: 'P1' }, 'launch_cancel', { id: L1 }), { status: 200, body: { ok: true, cancel_status: 'pending' } })
  assert.deepEqual(rings, ['bell-w1'])
  assert.deepEqual(Object.keys(log[0].args), ['p_actor', 'p_id'])
  await handleNodeLaunchAction(edgeDeps(db, log, rings), { id: 'P1' }, 'launch_cancel', { id: L1 })
  assert.deepEqual(rings, ['bell-w1'], '重複要求不再敲門鈴')
  const signed = []
  await handleNodeLaunchAction(edgeDeps(db, signed, rings), { id: 'W1' }, 'launch_cancel', { id: L2 }, U1)
  assert.equal(signed[0].args.p_signed_user, U1)
  assert.equal((await row(db, L2)).cancel_status, 'pending')
  assert.deepEqual(await bad400('P2', 'launch_cancel', { id: L3 }), [404, 'not_found'])
  await handleNodeLaunchAction(edgeDeps(db), { id: 'W1' }, 'launch_pending', {})
  for (const bad of [{ id: L1, outcome: 'x' }, { id: 'y', outcome: 'closed' }, { id: L1 }]) assert.deepEqual(await bad400('W1', 'launch_cancel_result', bad), [400, 'bad_request'])
  assert.deepEqual(await handleNodeLaunchAction(edgeDeps(db), { id: 'W1' }, 'launch_cancel_result', { id: L1, outcome: 'closed', detail: 'd'.repeat(900) }), { status: 200, body: { ok: true } })
  assert.equal((await row(db, L1)).cancel_detail.length, 500)
})

test('#3891 靜態：兩個新動作都在 Edge 的開窗動作清單；launch_cancel 要本人簽章', () => {
  assert.ok(LAUNCH_ACTIONS.has('launch_cancel') && LAUNCH_ACTIONS.has('launch_cancel_result'))
  const index = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8')
  assert.match(index, /action === "launch" \|\| action === "launchers" \|\| action === "launch_cancel"\) \? await signedUserId/)
})
