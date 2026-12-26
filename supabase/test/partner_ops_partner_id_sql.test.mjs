// 管理夥伴視窗與封存收夥伴編號（#2479 B3）：20261130600000_partner_ops_partner_id.sql
// 靜態：回復檔的函式逐字等於上一版；權限與屬性；只加欄位與參數。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261130600000_partner_ops_partner_id.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
// 一支函式在某個檔裡的整段定義（不分大小寫找開頭，到 $function$; 為止）
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const OP = 'public.asn_relay_partner_op'
// 本張改寫的函式 → 本張之前最後一次定義它的檔（最早兩支當時叫 irori_relay_*，之後只改了函式名）
const PREVIOUS = {
  [OP]: ['20261129800000_partner_op_resume_current_first.sql', OP],
  'public.asn_relay_partner_ops': ['20261022120000_partner_ops.sql', 'public.irori_relay_partner_ops'],
  'public.asn_relay_partner_op_pending': ['20261022120000_partner_ops.sql', 'public.irori_relay_partner_op_pending'],
  'public.asn_relay_partner_archive': ['20261123120000_online_window.sql', 'public.asn_relay_partner_archive'],
}
const SIG = {
  old: 'public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text)',
  now: 'public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text)',
  others: ['public.asn_relay_partner_ops(text, uuid, uuid[])', 'public.asn_relay_partner_op_pending(text)',
    'public.asn_relay_partner_archive(text, uuid, text, text, text, boolean)'],
}

test('靜態：回復檔改回去的四支函式逐字＝上一版（早期兩支只差改名）', () => {
  assert.equal(files.filter(f => f.startsWith('20261130600000_')).length, 1, '版本號沒撞')
  for (const [name, [file, was]] of Object.entries(PREVIOUS)) {
    // 那一檔之後、本張之前，沒有別的檔用現在的名字重新定義過（改名那支只重建舊名薄包裝，不算）
    assert.ok(files.includes(file) && file < F, file)
    assert.deepEqual(files.filter(f => f > file && f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`)), [], `${name} 本張之前最後一次定義`)
    const prev = body(read(file), was).replace(`function ${was}(`, `function ${name}(`)
    assert.equal(body(down, name), prev, name)
  }
})

test('靜態：兩邊都在交易內；函式都是 security definer 加空 search_path；只加欄位、套用時不刪列不轉換資料；回復不刪欄', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 4)
  for (const h of heads) assert.match(h, /security definer\s+set search_path (to|=) ''/i, h)
  const outside = code(mig).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
  assert.doesNotMatch(outside, /drop table|drop column|truncate|delete from|update relay|insert into|primary key/i)
  assert.deepEqual(outside.match(/alter table[^;]*;/gi), ['alter table relay.partner_ops add column if not exists partner_id text;'])
  assert.deepEqual(outside.match(/drop function[^;]*;/gi), [`drop function if exists ${SIG.old};`])
  assert.doesNotMatch(code(mig), /grant [^;]*to (anon|authenticated|public)/i)
  assert.doesNotMatch(code(down).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /drop column|drop table|truncate|delete from|alter table/i)
  for (const sql of [mig, down]) {
    for (const s of [sql === mig ? SIG.now : SIG.old, ...SIG.others]) {
      assert.ok(sql.includes(`revoke all on function ${s} from public, anon, authenticated;`), s)
      assert.ok(sql.includes(`grant execute on function ${s} to service_role;`), s)
    }
  }
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261130600000_partner_ops_partner_id_down\.sql/m)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', PC2 = 'wrk7c3', CLOSED = 'cls4d4', OFF = 'off5e5', OTHER = 'qqq3c4', NOTMINE = 'ntm6f6'
const P = n => `p_${String(n).padStart(20, '0')}`
const S = n => `sess-${String(n).padStart(4, '0')}-aaaa`

const apply = (db, f) => db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
async function boot(include = f => f <= F) {
  const db = track(await PGlite.after([`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.filter(include).map(f => read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))]))
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');`)
  const node = (id, o = {}) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, last_seen_at, launcher)
     values ($1, $1, $2, $3, 'member', $4, $5, 'active', '電腦', now() - $6::interval, $7::jsonb)`,
    [id, 'k-' + id, 'bell-' + id, o.tenant ?? T1, o.owner ?? U1, o.ago ?? '0 seconds', o.launcher === undefined ? '{"profiles":[{"id":"claude"}]}' : o.launcher])
  await node(PH, { launcher: null }); await node(PC); await node(PC2); await node(CLOSED, { launcher: null })
  await node(OFF, { ago: '1 hour' }); await node(OTHER, { tenant: T2, owner: U2 }); await node(NOTMINE, { owner: U2 })
  return db
}

/** 呼叫端共用的小工具。op／archive 用具名參數（和後台函式的呼叫方式一樣）；沒給 pid 就完全不送 p_partner_id */
function tools(db) {
  const q = async (t, a) => (await db.query(t, a)).rows
  const partner = (id, node, name, o = {}) => q(
    `insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine, updated_at) values ($1, $2, $3, $4, $5, $6, now() - $7::interval)`,
    [id, o.tenant ?? T1, node, name, o.session === undefined ? null : o.session, o.engine === undefined ? 'claude' : o.engine, o.ago ?? '0 seconds'])
  const oldName = (id, name, ago = '1 day') => q(`insert into relay.partner_names(partner_id, name, renamed_at) values ($1, $2, now() - $3::interval)`, [id, name, ago])
  const roster = (node, name, engine = 'claude') => q(`insert into relay.roster(node, name, engine) values ($1, $2, $3)`, [node, name, engine])
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    return (await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k])))[0].r
  }
  const op = (o = {}) => call('asn_relay_partner_op', {
    p_actor: o.actor ?? PH, p_signed_user: o.user === undefined ? U1 : o.user, p_node: o.node ?? PC, p_name: o.name ?? null,
    p_op: o.op ?? 'info', p_new_name: o.new_name ?? null, p_model: o.model ?? null, p_note: o.note ?? null,
    ...(o.pid === undefined ? {} : { p_partner_id: o.pid }),
  })
  const archive = (o = {}) => call('asn_relay_partner_archive', {
    p_actor: o.actor ?? PH, p_signed_user: o.user === undefined ? U1 : o.user, p_node: o.node ?? PC, p_name: o.name ?? null,
    p_partner_id: o.pid ?? null, p_archived: o.archived ?? true,
  })
  const stored = async r => {
    assert.ok(r.id, `應該建立操作：${JSON.stringify(r)}`)
    return (await q('select node, name, partner_id, op, session_id from relay.partner_ops where id = $1', [r.id]))[0]
  }
  const clearOps = () => q('delete from relay.partner_ops')
  const opCount = async () => (await q('select count(*)::int n from relay.partner_ops'))[0].n
  const archives = () => q('select node, key, name, was_offline from relay.partner_archives order by node, key')
  return { db, q, partner, oldName, roster, call, op, archive, stored, clearOps, opCount, archives }
}
const world = async include => tools(await boot(include))

// 一台節點的固定資料：在線的夥伴、讓出名字的、沒有夥伴資料的視窗、保護名單
async function seed(w) {
  await w.partner(P(1), PC, '甲', { session: S(1) })
  await w.partner(P(2), PC, '乙', { session: null })
  await w.partner(P(3), PC, null, { session: S(3) }); await w.oldName(P(3), '舊丙', '3 days')
  await w.partner(P(4), PC, '丁', { session: S(4), engine: 'codex' })
  await w.partner(P(5), PC, '離線戊', { session: S(5) })
  await w.partner(P(6), PC2, '別台己', { session: S(6) })
  await w.partner(P(7), OTHER, '別租戶庚', { session: S(7), tenant: T2 })
  await w.partner(P(8), PC, '家用收發室', { session: S(8) })
  await w.partner(P(9), PC, '通知窗', { session: S(9), engine: 'asn' })
  for (const [n, e] of [['甲', 'claude'], ['乙', 'claude'], ['沒夥伴', 'claude'], ['家用收發室', 'claude'], ['通知窗', 'asn']]) await w.roster(PC, n, e)
  await w.roster(PC2, '別台己')
}

const normalize = value => {
  const seen = new Map()
  return JSON.parse(JSON.stringify(value)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => { if (!seen.has(id)) seen.set(id, `U${seen.size + 1}`); return seen.get(id) })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(\+\d\d:\d\d|Z)/g, 'T'))
}
const withoutPid = list => list.map(({ partner_id: _p, ...rest }) => rest)

test('只帶名字的呼叫：回應、寫下的操作與封存、取走與查進度，套用前後相同（只多 partner_id）', { skip }, async () => {
  const run = async w => {
    await seed(w)
    const out = []
    const say = async (label, p) => out.push([label, await p])
    await say('詳情', w.op({ name: '甲' }))
    await say('忙碌', w.op({ name: '甲', op: 'close' }))
    await say('沒夥伴資料的視窗', w.op({ name: '沒夥伴', op: 'close' }))
    await say('改名撞名', w.op({ name: '乙', op: 'rename', new_name: '甲' }))
    await say('改名', w.op({ name: '乙', op: 'rename', new_name: '新乙' }))
    await say('不在名單', w.op({ name: '離線戊', op: 'close' }))
    await say('ASN 視窗', w.op({ name: '通知窗' }))
    await say('收發室', w.op({ name: '家用收發室' }))
    await say('沒簽章', w.op({ name: '甲', user: null }))
    await say('別人的節點', w.op({ name: '甲', node: NOTMINE }))
    await say('沒名字', w.op({}))
    await say('名字太長', w.op({ name: 'x'.repeat(81) }))
    await say('喚醒 7 天內舊名', w.op({ name: '舊丙', op: 'resume' }))
    await say('喚醒現名', w.op({ name: '離線戊', op: 'resume' }))
    await say('喚醒在線', w.op({ name: '甲', op: 'resume' }))
    await say('喚醒引擎不符', w.op({ name: '丁', op: 'resume' }))
    await say('喚醒沒這位', w.op({ name: '沒這位', op: 'resume' }))
    await say('封存有夥伴', w.archive({ name: '甲' }))
    await say('封存沒夥伴', w.archive({ name: '沒夥伴' }))
    await say('封存舊名（不在名單）', w.archive({ name: '舊丙' }))
    await say('封存收發室', w.archive({ name: '家用收發室' }))
    await say('封存 ASN 視窗', w.archive({ name: '通知窗' }))
    await say('封存沒名字', w.archive({}))
    const rows = await w.q('select requested_by, node, name, op, session_id, new_name, model, note, status from relay.partner_ops order by created_at')
    const ids = (await w.q('select id from relay.partner_ops')).map(r => r.id)
    const listed = await w.call('asn_relay_partner_ops', { p_actor: PH, p_signed_user: U1, p_ids: ids })
    const pending = await w.call('asn_relay_partner_op_pending', { p_node: PC })
    const archives = await w.archives()
    await say('取消封存', w.archive({ name: '甲', archived: false }))
    return normalize({ out, rows, listed: { ops: withoutPid(listed.ops) }, pending: withoutPid(pending), archives, after: await w.archives() })
  }
  const before = await run(await world(f => f < F))
  const after = await run(await world())
  assert.equal(before.out.filter(([, r]) => r.id || r.ok).length >= 7, true, '比對的內容真的有成功的操作')
  assert.equal(before.pending.length >= 4, true, '比對的內容真的有取走的操作')
  assert.deepEqual(after, before)
})

test('只帶名字：記下換到的夥伴編號——名單上的目標只認目前的名字，喚醒才認 7 天內的舊名；換不到就是空的', { skip }, async () => {
  const w = await world()
  await seed(w)
  assert.equal((await w.stored(await w.op({ name: '甲' }))).partner_id, P(1))
  assert.equal((await w.stored(await w.op({ name: '沒夥伴' }))).partner_id, null)
  assert.equal((await w.stored(await w.op({ name: '舊丙', op: 'resume' }))).partner_id, P(3))
  // 名單上有一個叫某舊名的視窗（夥伴資料還沒跟上）：不能記成當年叫這個名字的那位
  await w.clearOps()
  await w.oldName(P(2), '沿用名', '1 day')
  await w.roster(PC, '沿用名')
  assert.equal((await w.stored(await w.op({ name: '沿用名' }))).partner_id, null)
  // 夥伴資料屬於別的租戶：不記
  await w.partner(P(20), PC, '外人', { tenant: T2 })
  await w.roster(PC, '外人')
  assert.equal((await w.stored(await w.op({ name: '外人' }))).partner_id, null)
})

test('帶夥伴編號：名字可以不帶；記下的名字是那位目前的名字；取走與查進度都回編號', { skip }, async () => {
  const w = await world()
  await seed(w)
  const r = await w.op({ pid: P(1), op: 'model', model: 'opus' })
  assert.equal(r.bell_topic, `bell-${PC}`)
  assert.deepEqual(await w.stored(r), { node: PC, name: '甲', partner_id: P(1), op: 'model', session_id: null })
  assert.equal((await w.stored(await w.op({ pid: P(2), op: 'rename', new_name: '乙二' }))).name, '乙')
  const wake = await w.op({ pid: P(5), op: 'resume' })
  assert.deepEqual(await w.stored(wake), { node: PC, name: '離線戊', partner_id: P(5), op: 'resume', session_id: S(5) })
  const listed = await w.call('asn_relay_partner_ops', { p_actor: PH, p_signed_user: U1, p_ids: [r.id, wake.id] })
  assert.deepEqual(listed.ops.map(o => [o.name, o.partner_id]).sort(), [['甲', P(1)], ['離線戊', P(5)]].sort())
  const pending = await w.call('asn_relay_partner_op_pending', { p_node: PC })
  assert.deepEqual(pending.map(o => [o.name, o.partner_id, o.session_id]).sort(), [['甲', P(1), null], ['乙', P(2), null], ['離線戊', P(5), S(5)]].sort())
  // p_partner_id 明確給 null＝沒帶
  await w.clearOps()
  assert.equal((await w.stored(await w.op({ pid: null, name: '甲' }))).partner_id, P(1))
  assert.deepEqual(await w.op({ pid: null }), { error: 'bad_request' })
})

test('帶夥伴編號的歸屬：別台、別租戶、不存在、格式不對都拒絕；簽章與節點的檢查照舊；一筆都不寫', { skip }, async () => {
  const w = await world()
  await seed(w)
  await w.roster(PC, '別台己'); await w.roster(PC, '別租戶庚')
  for (const [label, pid] of [['同一個人的另一台', P(6)], ['別租戶', P(7)], ['不存在', P(99)]]) {
    for (const o of ['info', 'close', 'resume']) assert.deepEqual(await w.op({ pid, op: o }), { error: 'not_found' }, `${label} ${o}`)
    assert.deepEqual(await w.op({ pid, name: '甲' }), { error: 'not_found' }, `${label}：另外帶名字也不退回用名字`)
    assert.deepEqual(await w.archive({ pid, name: '甲' }), { error: 'not_found' }, `${label} 封存`)
  }
  // 節點對、租戶不對的夥伴列
  await w.partner(P(20), PC, '外人', { tenant: T2 }); await w.roster(PC, '外人')
  assert.deepEqual(await w.op({ pid: P(20) }), { error: 'not_found' })
  for (const pid of ['', 'p_1', 'P_00000000000000000001', `${P(1)}x`, "p_' or true --"]) {
    assert.deepEqual(await w.op({ pid, name: '甲' }), { error: 'bad_request' }, pid)
  }
  assert.deepEqual(await w.op({ pid: P(1), user: null }), { error: 'forbidden' })
  assert.deepEqual(await w.op({ pid: P(1), user: U2 }), { error: 'forbidden' })
  assert.deepEqual(await w.op({ pid: P(7), node: OTHER }), { error: 'not_found' }, '目標節點不是簽章者的')
  await w.partner(P(21), NOTMINE, '他的', { session: S(21) }); await w.roster(NOTMINE, '他的')
  assert.deepEqual(await w.op({ pid: P(21), node: NOTMINE }), { error: 'not_found' }, '同租戶但目標節點不是簽章者的')
  assert.deepEqual(await w.archive({ pid: P(21), node: NOTMINE }), { error: 'not_found' })
  assert.equal(await w.opCount(), 0)
  assert.deepEqual(await w.archives(), [])
})

test('帶夥伴編號：名單、保護名單、開放與電腦在線的檢查和只帶名字時一樣', { skip }, async () => {
  const w = await world()
  await seed(w)
  assert.deepEqual(await w.op({ pid: P(5), op: 'close' }), { error: 'not_found' }, '不在名單上')
  assert.deepEqual(await w.op({ pid: P(3), op: 'close' }), { error: 'not_found' }, '目前沒有名字')
  assert.deepEqual(await w.op({ pid: P(8) }), { error: 'protected' })
  assert.deepEqual(await w.op({ pid: P(9) }), { error: 'protected' })
  assert.deepEqual(await w.op({ pid: P(8), op: 'resume' }), { error: 'protected' })
  assert.deepEqual(await w.op({ pid: P(1), op: 'resume' }), { error: 'already_online' })
  assert.deepEqual(await w.op({ pid: P(4), op: 'resume' }), { error: 'not_claude' })
  await w.partner(P(30), PC, '沒對話', { session: null })
  assert.deepEqual(await w.op({ pid: P(30), op: 'resume' }), { error: 'no_session' })
  await w.partner(P(31), CLOSED, '沒開放', { session: S(31) }); await w.roster(CLOSED, '沒開放')
  assert.deepEqual(await w.op({ pid: P(31), node: CLOSED, op: 'close' }), { error: 'no_launcher' })
  assert.ok((await w.op({ pid: P(31), node: CLOSED, op: 'info' })).id, '詳情不需要開放')
  await w.partner(P(32), OFF, '關機的', { session: S(32) })
  assert.deepEqual(await w.op({ pid: P(32), node: OFF, op: 'resume' }), { error: 'device_offline' })
  assert.deepEqual(await w.op({ pid: P(1), op: 'rename', new_name: '乙' }), { error: 'name_taken' })
})

test('帶夥伴編號喚醒目前沒有名字的夥伴：沒人持有那個名字才喚醒；沿用 7 天內最後用的名字；超過 7 天不認', { skip }, async () => {
  const w = await world()
  await w.partner(P(1), PC, null, { session: S(1) })
  await w.oldName(P(1), '更早', '5 days'); await w.oldName(P(1), '最後', '2 days')
  // 別台節點有人叫同一個名字不算
  await w.partner(P(4), PC2, '最後', { session: S(4) })
  assert.deepEqual(await w.stored(await w.op({ pid: P(1), op: 'resume' })), { node: PC, name: '最後', partner_id: P(1), op: 'resume', session_id: S(1) })
  // 名單上有同名的在線視窗、但還沒有夥伴持有這個名字：照名單的檢查擋
  await w.clearOps()
  await w.roster(PC, '最後')
  assert.deepEqual(await w.op({ pid: P(1), op: 'resume' }), { error: 'already_online' })
  await w.q('delete from relay.roster')
  await w.partner(P(3), PC, null, { session: S(3) }); await w.oldName(P(3), '太舊', '8 days')
  assert.deepEqual(await w.op({ pid: P(3), op: 'resume' }), { error: 'not_found' })
  assert.deepEqual(await w.op({ name: '太舊', op: 'resume' }), { error: 'not_found' }, '只帶名字時同樣的期限')
  assert.equal(await w.opCount(), 0)
})

test('帶夥伴編號喚醒、最後用的名字現在是另一位夥伴的：在線或離線都回 name_taken，不建操作；沒人持有才喚醒', { skip }, async () => {
  const w = await world()
  await w.partner(P(1), PC, null, { session: S(1) })
  await w.oldName(P(1), '更早', '5 days'); await w.oldName(P(1), '最後', '2 days')
  const wake = () => w.op({ pid: P(1), op: 'resume' })
  // 離線持有
  await w.partner(P(2), PC, '最後', { session: S(2) })
  assert.deepEqual(await wake(), { error: 'name_taken' }, '持有者不在線')
  // 不改挑更早、沒人持有的名字
  assert.equal((await w.q(`select relay.partner_resolve($1, '更早', true) r`, [PC]))[0].r, null)
  // 在線持有
  await w.roster(PC, '最後')
  assert.deepEqual(await wake(), { error: 'name_taken' }, '持有者在線')
  // 持有者的夥伴資料屬於別的租戶也一樣算有人持有
  await w.q('delete from relay.roster')
  await w.q('update relay.partners set tenant_id = $2 where partner_id = $1', [P(2), T2])
  assert.deepEqual(await wake(), { error: 'name_taken' })
  assert.equal(await w.opCount(), 0)
  assert.equal((await w.q(`select relay.partner_resolve($1, '最後') r`, [PC]))[0].r, P(2), '寄給這個名字仍是持有者')
  // 沒人持有
  await w.q('update relay.partners set current_name = null where partner_id = $1', [P(2)])
  assert.deepEqual(await w.stored(await wake()), { node: PC, name: '最後', partner_id: P(1), op: 'resume', session_id: S(1) })
})

test('名字和夥伴編號指向不同人：以編號為準（目標、對話、保護名單都看編號那位）', { skip }, async () => {
  const w = await world()
  await seed(w)
  assert.deepEqual(await w.stored(await w.op({ pid: P(2), name: '甲', op: 'close' })), { node: PC, name: '乙', partner_id: P(2), op: 'close', session_id: null })
  assert.deepEqual(await w.op({ pid: P(8), name: '甲' }), { error: 'protected' })
  assert.ok((await w.op({ pid: P(1), name: '家用收發室' })).id)
  await w.clearOps()
  assert.equal((await w.stored(await w.op({ pid: P(5), name: '甲', op: 'resume' }))).session_id, S(5), '名字在線、編號那位不在線')
  assert.deepEqual(await w.op({ pid: P(1), name: '離線戊', op: 'resume' }), { error: 'already_online' }, '名字不在線、編號那位在線')
  assert.ok((await w.op({ pid: P(1), name: 'x'.repeat(200) })).id, '帶了編號就不看名字')
  // 封存
  assert.deepEqual(await w.archive({ pid: P(2), name: '甲' }), { ok: true, archived: true })
  assert.deepEqual((await w.archives()).map(a => [a.key, a.name]), [[P(2), '乙']])
  assert.deepEqual(await w.archive({ pid: P(8), name: '甲' }), { error: 'protected' })
  assert.deepEqual(await w.archive({ pid: P(2), name: '家用收發室', archived: false }), { ok: true, archived: false })
  assert.deepEqual(await w.archives(), [])
})

test('忙碌：帶編號時同一位夥伴改名前下的操作也算；只帶名字照舊只看名字', { skip }, async () => {
  const w = await world()
  await seed(w)
  assert.ok((await w.op({ pid: P(1), op: 'handover' })).id)
  await w.q(`update relay.partners set current_name = '甲改' where partner_id = $1`, [P(1)])
  await w.roster(PC, '甲改')
  assert.deepEqual(await w.op({ pid: P(1), op: 'info' }), { error: 'busy' })
  assert.ok((await w.op({ pid: P(2), op: 'info' })).id, '別的夥伴不受影響')
  assert.ok((await w.op({ pid: P(1), op: 'close' })).id, '換班進行中放行關閉照舊')
  await w.clearOps()
  assert.ok((await w.op({ pid: P(1), op: 'handover' })).id)
  await w.q(`update relay.partners set current_name = '甲再改' where partner_id = $1`, [P(1)])
  await w.roster(PC, '甲再改')
  assert.ok((await w.op({ name: '甲再改' })).id, '只帶名字：和上一版一樣只看名字')
  // 只帶名字下的操作，帶編號的呼叫用名字比得到
  assert.deepEqual(await w.op({ pid: P(1), op: 'info' }), { error: 'busy' })
})

test('只帶名字喚醒、沒有人現在叫這個名字而且兩位 7 天內用過：挑最後用這個名字的那位（和寄信解析相同）', { skip }, async () => {
  const w = await world()
  // 先用過的那位 updated_at 較新；上一版會挑它
  await w.partner(P(1), PC, null, { session: S(1), ago: '1 minute' }); await w.oldName(P(1), '共用名', '3 days')
  await w.partner(P(2), PC, null, { session: S(2), ago: '2 hours' }); await w.oldName(P(2), '共用名', '1 day')
  const r = await w.stored(await w.op({ name: '共用名', op: 'resume' }))
  assert.deepEqual([r.partner_id, r.session_id], [P(2), S(2)])
  assert.equal((await w.q(`select relay.partner_resolve($1, '共用名') r`, [PC]))[0].r, P(2))
  // 有人現在叫這個名字就是他
  await w.clearOps()
  await w.partner(P(3), PC, '共用名', { session: S(3), ago: '5 hours' })
  assert.equal((await w.stored(await w.op({ name: '共用名', op: 'resume' }))).partner_id, P(3))
})

test('租戶：只帶名字喚醒改成先挑人再看租戶（和上一版不同）；名單上的目標與封存照舊；帶編號只認同租戶', { skip }, async () => {
  const run = async w => {
    // 現在叫這個名字的那位屬於別的租戶，同租戶另有一位 7 天內用過它
    await w.partner(P(1), PC, '共名', { session: S(1), tenant: T2 })
    await w.partner(P(2), PC, null, { session: S(2) }); await w.oldName(P(2), '共名', '1 day')
    // 沒有人現在叫這個名字：最後用它的那位屬於別的租戶
    await w.partner(P(3), PC, null, { session: S(3), tenant: T2 }); await w.oldName(P(3), '舊共名', '1 day')
    await w.partner(P(4), PC, null, { session: S(4) }); await w.oldName(P(4), '舊共名', '3 days')
    const wake = async name => {
      const r = await w.op({ name, op: 'resume' })
      // 套用前沒有 partner_id 欄，這裡只讀對話編號
      return r.id ? (await w.q('select session_id from relay.partner_ops where id = $1', [r.id]))[0].session_id : r.error
    }
    const out = { held: await wake('共名'), released: await wake('舊共名') }
    await w.clearOps(); await w.roster(PC, '共名')
    out.live = (await w.op({ name: '共名' })).id ? 'ok' : 'no'
    await w.archive({ name: '共名' })
    out.archive = (await w.archives()).map(a => a.key)
    return out
  }
  const live = { live: 'ok', archive: [`n:${PC}/共名`] }
  assert.deepEqual(await run(await world(f => f < F)), { held: S(2), released: S(4), ...live })
  const w = await world()
  assert.deepEqual(await run(w), { held: 'not_found', released: 'not_found', ...live })
  assert.deepEqual(await w.q('select partner_id from relay.partner_ops'), [{ partner_id: null }], '別租戶的編號不記在操作上')
  await w.clearOps(); await w.q('delete from relay.roster')
  assert.deepEqual(await w.op({ pid: P(1) }), { error: 'not_found' })
  assert.deepEqual(await w.op({ pid: P(3), op: 'resume' }), { error: 'not_found' })
  assert.deepEqual(await w.op({ pid: P(2), op: 'resume' }), { error: 'name_taken' }, '同租戶的那位：名字掛在別人身上')
  assert.deepEqual(await w.stored(await w.op({ pid: P(4), op: 'resume' })), { node: PC, name: '舊共名', partner_id: P(4), op: 'resume', session_id: S(4) })
})

test('指定接班之後：前任編號指到新視窗與它的對話，被併掉的編號找不到；跨節點接班以新節點為準', { skip }, async () => {
  const w = await world()
  const sync = async (node, windows) => (await w.call('asn_relay_partner_sync', { p_node: node, p_windows: JSON.stringify(windows) })).partners[0].partner_id
  const succeed = (pred, node, name) => w.call('asn_relay_partner_succeed', { p_user: U1, p_caller: PH, p_predecessor: pred, p_node: node, p_name: name })
  const a = await sync(PC, [{ name: '前任', session_id: S(1), engine: 'claude' }])
  const b = await sync(PC, [{ name: '接班', session_id: S(2), engine: 'claude' }])
  await w.roster(PC, '接班')
  assert.deepEqual(await w.op({ pid: a }), { error: 'not_found' }, '接班前：前任的視窗不在名單上')
  const early = await w.op({ pid: b })
  assert.ok(early.id)
  assert.deepEqual(await succeed(a, PC, '接班'), { ok: true, partner_id: a })
  assert.deepEqual(await w.op({ pid: a }), { error: 'busy' }, '接班前下給新視窗的操作還沒完成')
  assert.equal((await w.stored(early)).partner_id, b, '指定接班不改寫已下的操作')
  await w.clearOps()
  assert.deepEqual(await w.op({ pid: b }), { error: 'not_found' })
  assert.deepEqual(await w.archive({ pid: b }), { error: 'not_found' })
  assert.deepEqual(await w.stored(await w.op({ pid: a, op: 'close' })), { node: PC, name: '接班', partner_id: a, op: 'close', session_id: null })
  await w.clearOps()
  assert.equal((await w.stored(await w.op({ name: '接班' }))).partner_id, a)
  await w.clearOps(); await w.q('delete from relay.roster')
  for (const o of [{ pid: a }, { name: '接班' }, { name: '前任' }]) {
    const s = await w.stored(await w.op({ ...o, op: 'resume' }))
    assert.deepEqual([s.partner_id, s.session_id], [a, S(2)], JSON.stringify(o))
    await w.clearOps()
  }
  // 跨節點接班
  await sync(PC2, [{ name: '換台', session_id: S(3), engine: 'claude' }])
  assert.deepEqual(await succeed(a, PC2, '換台'), { ok: true, partner_id: a })
  await w.roster(PC2, '換台')
  assert.deepEqual(await w.op({ pid: a }), { error: 'not_found' }, '舊節點')
  assert.deepEqual(await w.stored(await w.op({ pid: a, node: PC2 })), { node: PC2, name: '換台', partner_id: a, op: 'info', session_id: null })
})

test('上限：每台每小時 30 次、每個租戶封存 500 筆，帶編號和只帶名字都一樣擋', { skip }, async () => {
  const w = await world()
  await seed(w)
  await w.q(`insert into relay.partner_ops(requested_by, node, name, op, status, done_at) select $1, $2, '別的', 'info', 'ok', now() from generate_series(1, 29)`, [PH, PC])
  assert.ok((await w.op({ pid: P(1) })).id, '第 30 次')
  assert.deepEqual(await w.op({ pid: P(2) }), { error: 'rate_limited' })
  assert.deepEqual(await w.op({ name: '乙' }), { error: 'rate_limited' })
  assert.deepEqual(await w.op({ pid: P(5), op: 'resume' }), { error: 'rate_limited' })
  assert.ok((await w.op({ pid: P(6), node: PC2 })).id, '別台不受影響')
  await w.q(`update relay.partner_ops set created_at = now() - interval '61 minutes'`)
  assert.ok((await w.op({ pid: P(2) })).id)
  // 封存
  await w.q(`insert into relay.partner_archives(tenant_id, key, node, name, was_offline, archived_by)
    select $1, 'n:' || $2 || '/舊' || g, $2, '舊' || g, false, $3 from generate_series(1, 499) g`, [T1, PC, PH])
  assert.deepEqual(await w.archive({ pid: P(1) }), { ok: true, archived: true }, '第 500 筆')
  assert.deepEqual(await w.archive({ pid: P(2) }), { error: 'rate_limited' })
  assert.deepEqual(await w.archive({ name: '沒夥伴' }), { error: 'rate_limited' })
  assert.deepEqual(await w.archive({ name: '甲' }), { ok: true, archived: true }, '已經在裡面的那一筆（名字換到同一個編號）可以重送')
  assert.deepEqual(await w.archive({ pid: P(1), archived: false }), { ok: true, archived: false })
  assert.deepEqual(await w.archive({ pid: P(2) }), { ok: true, archived: true })
})

test('舊名薄包裝（8 個參數）照常可用；管理視窗函式只有一支；只有 service_role 能呼叫', { skip }, async () => {
  const w = await world()
  await seed(w)
  const r = (await w.q('select public.irori_relay_partner_op($1,$2,$3,$4,$5,$6,$7,$8) r', [PH, U1, PC, '甲', 'info', null, null, null]))[0].r
  assert.equal((await w.stored(r)).partner_id, P(1))
  assert.ok((await w.q('select public.asn_relay_partner_op($1,$2,$3,$4,$5,$6,$7,$8) r', [PH, U1, PC, '乙', 'info', null, null, null]))[0].r.id)
  assert.ok((await w.q(`select public.irori_relay_partner_op_pending($1) r`, [PC]))[0].r.every(o => 'partner_id' in o))
  await apply(w.db, F) // 重跑本張不會多出同名函式
  assert.equal((await w.q(`select count(*)::int n from pg_proc where proname = 'asn_relay_partner_op'`))[0].n, 1)
  for (const sig of [SIG.now, ...SIG.others]) {
    const [can] = await w.q(`select has_function_privilege('anon', $1, 'execute') anon, has_function_privilege('authenticated', $1, 'execute') auth,
      has_function_privilege('service_role', $1, 'execute') svc`, [sig])
    assert.deepEqual(can, { anon: false, auth: false, svc: true }, sig)
  }
})

const snapshot = async db => (await db.query(`select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) d, p.proacl::text acl, p.prosecdef secdef, p.proconfig::text cfg
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('relay', 'public') and p.prokind = 'f' order by 1`)).rows

test('套用不改既有資料；回復後函式定義與權限和套用前相同、資料與欄位留著，可以再套回去', { skip }, async () => {
  const w = await world(f => f < F)
  await seed(w)
  assert.ok((await w.op({ name: '甲' })).id)
  assert.ok((await w.archive({ name: '乙' })).ok)
  const data = async () => ({
    ops: (await w.q(`select to_jsonb(o) - 'partner_id' j from relay.partner_ops o order by created_at`)).map(r => r.j),
    archives: await w.q('select * from relay.partner_archives order by key'),
    partners: await w.q('select * from relay.partners order by partner_id'),
    roster: await w.q('select * from relay.roster order by node, name'),
  })
  const before = { fns: await snapshot(w.db), data: await data() }
  await apply(w.db, F)
  assert.deepEqual(await data(), before.data)
  assert.deepEqual(await w.q('select partner_id from relay.partner_ops'), [{ partner_id: null }], '舊列不回填')
  const applied = await snapshot(w.db)
  await w.clearOps()
  assert.ok((await w.op({ pid: P(1) })).id)
  const kept = await w.q('select partner_id from relay.partner_ops')
  await w.db.exec(down)
  assert.deepEqual(await snapshot(w.db), before.fns)
  assert.deepEqual(await w.q('select partner_id from relay.partner_ops'), kept, '回復不刪欄、記下的值還在')
  await w.clearOps()
  assert.ok((await w.op({ name: '甲' })).id, '回復後只帶名字照常')
  await apply(w.db, F)
  assert.deepEqual(await snapshot(w.db), applied)
})

closeAtEnd()
