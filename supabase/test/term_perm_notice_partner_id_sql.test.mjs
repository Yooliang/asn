// 看畫面、權限框、等待與交接通知、夥伴頭像收夥伴編號（#2479 B4）：20261130740000_term_perm_notice_partner_id.sql
// 靜態：回復檔的函式逐字等於上一版；權限與屬性；只加欄位、參數與一支函式。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261130740000_term_perm_notice_partner_id.sql'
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
// 本張改寫的函式 → 本張之前最後一次定義它的檔
const PREVIOUS = {
  'public.asn_relay_term_view_start': '20261108100000_term_view_scope.sql',
  'public.asn_relay_term_view_pending': '20261109120000_mobile_view_platform.sql',
  'public.asn_relay_perm_req_create': '20261119200000_web_sessions.sql',
  'public.asn_relay_perm_req_list': '20261114100000_perm_requests_full_options.sql',
  'public.asn_relay_perm_req_take': '20261105130000_perm_requests.sql',
  'public.asn_relay_waiting_notice': '20261130200000_waiting_notice_partner_down.sql',
  'public.asn_relay_compact_notice': '20261124100000_unnamed_device_label.sql',
  'public.asn_relay_set_partner_avatar': '20261028220000_partner_avatar.sql',
}
// 加了參數的五支：[上一版簽章, 本張簽章]
const CHANGED = [
  ['public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text)', 'public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text, text)'],
  ['public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer)', 'public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text)'],
  ['public.asn_relay_waiting_notice(text, text, text, text, text)', 'public.asn_relay_waiting_notice(text, text, text, text, text, text)'],
  ['public.asn_relay_compact_notice(text, text, integer, text, text, integer)', 'public.asn_relay_compact_notice(text, text, integer, text, text, integer, text)'],
  ['public.asn_relay_set_partner_avatar(text, text, text)', 'public.asn_relay_set_partner_avatar(text, text, text, text)'],
]
const SAME = ['public.asn_relay_term_view_pending(text)', 'public.asn_relay_perm_req_list(text, uuid)', 'public.asn_relay_perm_req_take(text)']

test('靜態：回復檔改回去的八支函式逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261130740000_')).length, 1, '版本號沒撞')
  for (const [name, file] of Object.entries(PREVIOUS)) {
    assert.ok(files.includes(file) && file < F, file)
    assert.deepEqual(files.filter(f => f > file && f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`)), [], `${name} 本張之前最後一次定義`)
    assert.equal(body(down, name), body(read(file), name), name)
  }
})

test('靜態：兩邊都在交易內；函式都是 security definer 加空 search_path；只加欄位與參數、套用時不刪列不轉換資料；回復不刪欄', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 9)
  for (const h of heads) assert.match(h, /security definer\s+set search_path (to|=) ''/i, h)
  const outside = code(mig).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
  assert.doesNotMatch(outside, /drop table|drop column|truncate|delete from|update relay|insert into|primary key/i)
  assert.deepEqual(outside.match(/alter table[^;]*;/gi), [
    'alter table relay.term_views add column if not exists partner_id text;',
    'alter table relay.perm_requests add column if not exists partner_id text;',
  ])
  assert.deepEqual(outside.match(/drop function[^;]*;/gi), CHANGED.map(([old]) => `drop function if exists ${old};`))
  assert.doesNotMatch(code(mig), /grant [^;]*to (anon|authenticated|public)/i)
  assert.doesNotMatch(code(down).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /drop column|drop table|truncate|delete from|alter table/i)
  for (const [sql, side] of [[mig, 1], [down, 0]]) {
    for (const s of [...CHANGED.map(c => c[side]), ...SAME]) {
      assert.ok(sql.includes(`revoke all on function ${s} from public, anon, authenticated;`), s)
      assert.ok(sql.includes(`grant execute on function ${s} to service_role;`), s)
    }
  }
  assert.ok(mig.includes('revoke all on function relay.partner_name_on(text, text) from public, anon, authenticated;'))
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261130740000_term_perm_notice_partner_id_down\.sql/m)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', PC2 = 'wrk7c3', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const PUB = 'a'.repeat(43), DSIG = 'c'.repeat(342), HASH = 'a'.repeat(64)
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
const BAD_IDS = ['', 'p_1', 'P_00000000000000000001', `${P(1)}x`, "p_' or true --"]
let seq = 0
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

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
  for (const [id, tenant, owner] of [[PH, T1, U1], [PC, T1, U1], [PC2, T1, U1], [OTHER, T2, U2]]) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, last_seen_at)
      values ($1, $1, $2, $3, 'member', $4, $5, 'active', '電腦', now())`, [id, 'k-' + id, 'bell-' + id, tenant, owner])
    await db.query('insert into relay.device_keys(node, tenant_id, sign_pub) values ($1, $2, $3)', [id, tenant, PUB])
  }
  return db
}

/** 呼叫端共用的小工具：後台函式一律用具名參數（和後台函式的呼叫方式一樣）；沒給 pid 就完全不送 p_partner_id */
function tools(db) {
  const q = async (t, a) => (await db.query(t, a)).rows
  const partner = (id, node, name, o = {}) => q('insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)', [id, o.tenant ?? T1, node, name])
  const oldName = (id, name, ago = '1 day') => q('insert into relay.partner_names(partner_id, name, renamed_at) values ($1, $2, now() - $3::interval)', [id, name, ago])
  const rename = (id, name) => q('update relay.partners set current_name = $2 where partner_id = $1', [id, name])
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    return (await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k])))[0].r
  }
  const pidArg = o => (o.pid === undefined ? {} : { p_partner_id: o.pid })
  const view = (o = {}) => call('asn_relay_term_view_start', {
    p_actor: o.actor ?? PH, p_signed_user: o.user === undefined ? U1 : o.user, p_id: o.id ?? uuid(), p_to_node: o.node ?? PC,
    p_window_name: o.name === undefined ? null : o.name, p_d_eph_pub: PUB, p_d_sig: DSIG, p_expires_at: new Date(Date.now() + 9 * 60_000).toISOString(),
    ...(o.scope === null ? {} : { p_scope: o.scope ?? 'view' }), ...pidArg(o),
  })
  const perm = (o = {}) => call('asn_relay_perm_req_create', {
    p_node: o.node ?? PC, p_window_name: o.name === undefined ? null : o.name, p_prompt_text: '要執行嗎', p_complete: true,
    p_options: JSON.stringify([{ n: 1, label: 'Yes' }]), p_hash: HASH,
    ...(o.short ? {} : { p_options_full: null, p_risk: null, p_full_len: null }), ...pidArg(o),
  })
  // 通知：先把先前寄的信挪出限流時間窗，回函式回傳與這次寄出的內文
  const notice = async (fn, args) => {
    await q(`update relay.messages set created_at = now() - interval '2 hours'`)
    const res = await call(fn, args)
    const mails = await q(`select distinct kind, body from relay.messages where created_at > now() - interval '1 hour'`)
    return { res, mails }
  }
  const waiting = (o = {}) => notice('asn_relay_waiting_notice', { p_node: o.node ?? PC, p_window: o.name === undefined ? null : o.name, p_kind: o.kind ?? 'other', p_detail: o.detail ?? null, p_tool: o.tool ?? null, ...pidArg(o) })
  const compact = (o = {}) => notice('asn_relay_compact_notice', { p_node: o.node ?? PC, p_window: o.name === undefined ? null : o.name, p_count: 3, p_kind: o.kind ?? 'remind_off', p_reason: null, p_pct: 50, ...pidArg(o) })
  const avatar = (o = {}) => call('asn_relay_set_partner_avatar', { p_node: o.node ?? PC, p_agent: o.name === undefined ? null : o.name, p_avatar: o.avatar === undefined ? PNG : o.avatar, ...pidArg(o) })
  // 整列讀成 jsonb 再挑欄位：「套用前」還沒有 partner_id 欄，同一支也能讀
  const rowsOf = async (table, keys) => (await q(`select to_jsonb(t) j from relay.${table} t order by created_at, id`)).map(r => Object.fromEntries(keys.map(k => [k, r.j[k]])))
  const views = () => rowsOf('term_views', ['to_node', 'window_name', 'partner_id', 'scope', 'status', 'end_reason'])
  const perms = () => rowsOf('perm_requests', ['node', 'window_name', 'partner_id', 'status'])
  const avatars = () => q('select partner_id from relay.partners where avatar is not null order by partner_id')
  const clear = () => db.exec('delete from relay.term_views; delete from relay.perm_requests; delete from relay.partner_avatar_sets; update relay.partners set avatar = null, avatar_updated_at = null;')
  return { db, q, partner, oldName, rename, call, view, perm, waiting, compact, avatar, views, perms, avatars, clear }
}
const world = async include => tools(await boot(include))

// 固定資料：同一台的兩位、讓出名字的、別台的、別租戶節點的、掛在本台但租戶不符的
async function seed(w) {
  await w.partner(P(1), PC, '甲')
  await w.partner(P(2), PC, '乙')
  await w.partner(P(3), PC, null); await w.oldName(P(3), '舊丙', '3 days')
  await w.partner(P(6), PC2, '別台己')
  await w.partner(P(7), OTHER, '別租戶庚', { tenant: T2 })
  await w.partner(P(20), PC, '外人', { tenant: T2 })
}
// 不屬於「這台節點、同租戶、目前有名字」的編號
const FOREIGN_IDS = [['同一個人的另一台', P(6), '別台己'], ['別租戶', P(7), '別租戶庚'], ['不存在', P(99), '甲'], ['目前沒有名字', P(3), '舊丙'], ['本台但租戶不符', P(20), '外人']]

const normalize = value => {
  const seen = new Map()
  return JSON.parse(JSON.stringify(value, (k, v) => (k === 'partner_id' || k === 'expires_s' || k === 'expires_at' || k === 'avatar_updated_at' ? undefined : v))
    .replace(/t[vi]_[0-9a-f]{64}/g, 'TOPIC')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => { if (!seen.has(id)) seen.set(id, `U${seen.size + 1}`); return seen.get(id) }))
}

test('只帶名字的呼叫：回應、寫下的資料與通知內文，套用前後相同（只多 partner_id）', { skip }, async () => {
  const run = async w => {
    seq = 0
    await seed(w)
    const out = []
    const say = async (label, p) => out.push([label, await p])
    await say('看畫面（八個參數）', w.view({ name: '甲', scope: null }))
    await say('看畫面同視窗再發起', w.view({ name: '甲', scope: null }))
    await say('打字', w.view({ name: '乙', scope: 'input' }))
    await say('打字滿了', w.view({ name: '甲', scope: 'input' }))
    await say('沒夥伴資料的視窗', w.view({ name: '沒夥伴' }))
    await say('視窗名空白', w.view({ name: '' }))
    await say('沒簽章', w.view({ name: '甲', user: null }))
    await say('領取', w.call('asn_relay_term_view_pending', { p_node: PC }))
    const id = uuid()
    await say('權限框（九個參數）', w.perm({ name: '甲' }))
    await say('權限框忙碌', w.perm({ name: '甲' }))
    await say('權限框（六個參數）', w.perm({ name: '舊丙', short: true }))
    await say('權限框沒視窗名', w.perm({}))
    await say('權限框沒這張單', w.call('asn_relay_perm_req_decide', { p_actor: PH, p_signed_user: U1, p_id: id, p_choice_n: 1, p_hash: HASH }))
    const list = await w.call('asn_relay_perm_req_list', { p_actor: PH, p_signed_user: U1 })
    await say('列出', list)
    await say('決定', w.call('asn_relay_perm_req_decide', { p_actor: PH, p_signed_user: U1, p_id: list.requests[0].id, p_choice_n: 1, p_hash: HASH }))
    await say('領決定', w.call('asn_relay_perm_req_take', { p_node: PC }))
    for (const [kind, args] of [['other', {}], ['permission', { tool: 'Bash' }], ['input', { detail: '選哪個' }], ['partner_down', { tool: '3' }], ['handoff_wait', { detail: '25', tool: '3' }], ['login', {}], ['bogus', {}]]) {
      await say(`等待 ${kind}`, w.waiting({ name: '甲', kind, ...args }))
    }
    await say('等待：沒夥伴資料的名字', w.waiting({ name: '沒夥伴' }))
    await say('等待：沒名字', w.waiting({}))
    await say('交接', w.compact({ name: '甲' }))
    await say('交接：長名字', w.compact({ name: '長'.repeat(50), kind: 'auto' }))
    await say('交接：沒名字', w.compact({}))
    await say('頭像', w.avatar({ name: '甲' }))
    await say('頭像：舊名', w.avatar({ name: '舊丙' }))
    await say('頭像：別台的名字', w.avatar({ name: '別台己' }))
    await say('頭像：沒名字', w.avatar({}))
    await say('頭像：名字太長', w.avatar({ name: 'x'.repeat(101) }))
    await say('頭像：本台租戶不符的名字', w.avatar({ name: '外人' }))
    for (let i = 0; i < 5; i++) await say(`頭像第 ${i + 2} 次`, w.avatar({ name: '甲', avatar: null }))
    return normalize({ out, views: await w.views(), perms: await w.perms(), avatars: await w.avatars() })
  }
  const before = await run(await world(f => f < F))
  const after = await run(await world())
  const results = before.out.map(([, r]) => r.res ?? r)
  assert.ok(results.filter(r => r.id || r.ok).length >= 12, '比對的內容真的有成功的呼叫')
  assert.ok(before.out.some(([, r]) => r.mails?.length === 1), '比對的內容真的有寄出的通知')
  assert.deepEqual(after, before)
})

test('只帶名字：看畫面與權限框記下換到的夥伴編號（只認目前的名字、同租戶）；領取與列出回編號', { skip }, async () => {
  const w = await world()
  await seed(w)
  for (const [name, want] of [['甲', P(1)], ['舊丙', null], ['沒夥伴', null], ['外人', null], ['別台己', null]]) {
    await w.clear()
    assert.ok((await w.view({ name })).id, name)
    assert.ok((await w.perm({ name })).id, name)
    assert.deepEqual([(await w.views())[0].partner_id, (await w.perms())[0].partner_id], [want, want], name)
    assert.equal((await w.call('asn_relay_term_view_pending', { p_node: PC })).requests[0].partner_id, want, name)
    const [row] = (await w.call('asn_relay_perm_req_list', { p_actor: PH, p_signed_user: U1 })).requests
    assert.equal(row.partner_id, want, name)
    await w.call('asn_relay_perm_req_decide', { p_actor: PH, p_signed_user: U1, p_id: row.id, p_choice_n: 1, p_hash: HASH })
    assert.equal((await w.call('asn_relay_perm_req_take', { p_node: PC })).requests[0].partner_id, want, name)
  }
})

test('帶夥伴編號：權限框、通知、頭像可以不帶名字；名字是那位目前的名字；通知文字和用名字時相同', { skip }, async () => {
  const w = await world()
  await seed(w)
  assert.ok((await w.perm({ pid: P(1) })).id)
  assert.deepEqual(await w.perms(), [{ node: PC, window_name: '甲', partner_id: P(1), status: 'pending' }])
  for (const send of [w.waiting, w.compact]) {
    const byName = await send({ name: '甲' })
    const byId = await send({ pid: P(1) })
    assert.equal(byId.res.notify, 'sent')
    assert.deepEqual(byId.mails, byName.mails)
  }
  assert.deepEqual(await w.avatar({ pid: P(1) }).then(r => [r.ok, r.partner_id]), [true, P(1)])
  assert.deepEqual(await w.avatars(), [{ partner_id: P(1) }])
  // p_partner_id 明確給 null＝沒帶
  await w.clear()
  assert.ok((await w.perm({ pid: null, name: '甲' })).id)
  assert.deepEqual(await w.perm({ pid: null }), { error: 'bad_request' })
  assert.deepEqual((await w.waiting({ pid: null })).res, { error: 'bad_request' })
  assert.deepEqual((await w.compact({ pid: null })).res, { error: 'bad_request' })
  assert.deepEqual(await w.avatar({ pid: null }), { error: 'bad_request' })
})

test('帶夥伴編號的歸屬：不是這台節點、同租戶、目前有名字的夥伴一律拒絕，不退回用名字；一筆都不寫、一封都不寄', { skip }, async () => {
  const w = await world()
  await seed(w)
  const NOT_FOUND = { error: 'not_found' }
  for (const [label, pid, theirName] of FOREIGN_IDS) {
    // 另外帶一個本台有效的名字、帶那個編號自己的名字，都一樣拒絕
    for (const name of ['甲', theirName]) {
      assert.deepEqual(await w.view({ pid, name }), NOT_FOUND, `${label} 看畫面 ${name}`)
      assert.deepEqual(await w.perm({ pid, name }), NOT_FOUND, `${label} 權限框`)
      for (const send of [w.waiting, w.compact]) {
        const r = await send({ pid, name })
        assert.deepEqual([r.res, r.mails.length], [NOT_FOUND, 0], `${label} 通知`)
      }
      assert.deepEqual(await w.avatar({ pid, name }), NOT_FOUND, `${label} 頭像`)
    }
  }
  const BAD = { error: 'bad_request' }
  for (const pid of BAD_IDS) {
    assert.deepEqual(await w.view({ pid, name: '甲' }), BAD, pid)
    assert.deepEqual(await w.perm({ pid, name: '甲' }), BAD, pid)
    assert.deepEqual((await w.waiting({ pid, name: '甲' })).res, BAD, pid)
    assert.deepEqual((await w.compact({ pid, name: '甲' })).res, BAD, pid)
    assert.deepEqual(await w.avatar({ pid, name: '甲' }), BAD, pid)
  }
  // 別人的節點、沒簽章：照舊先擋
  assert.deepEqual(await w.view({ pid: P(1), name: '甲', user: null }), { error: 'forbidden' })
  assert.deepEqual(await w.view({ pid: P(7), name: '別租戶庚', node: OTHER }), { error: 'forbidden' })
  assert.deepEqual([await w.views(), await w.perms(), await w.avatars()], [[], [], []])
  // 同一台節點換成別人的編號指到自己那台才可以
  assert.ok((await w.perm({ pid: P(6), node: PC2 })).id)
})

test('名字和夥伴編號指向不同人：權限框、通知、頭像以編號為準', { skip }, async () => {
  const w = await world()
  await seed(w)
  assert.ok((await w.perm({ pid: P(2), name: '甲' })).id)
  assert.deepEqual((await w.perms()).map(r => [r.window_name, r.partner_id]), [['乙', P(2)]])
  assert.ok((await w.perm({ pid: P(1), name: 'x'.repeat(200) })).id, '帶了編號就不看名字')
  for (const send of [w.waiting, w.compact]) {
    const r = await send({ pid: P(2), name: '甲' })
    assert.equal(r.res.notify, 'sent')
    assert.match(r.mails[0].body, /乙/)
    assert.doesNotMatch(r.mails[0].body, /甲/)
  }
  assert.equal((await w.avatar({ pid: P(2), name: '甲' })).partner_id, P(2))
  assert.deepEqual(await w.avatars(), [{ partner_id: P(2) }])
})

test('讓出名字、名字已經是另一位夥伴的：舊編號拿不走那個名字；新持有者照常', { skip }, async () => {
  const w = await world()
  await seed(w)
  // P(1) 讓出「甲」，P(2) 改叫「甲」
  await w.rename(P(1), null); await w.oldName(P(1), '甲', '1 minute'); await w.rename(P(2), '甲')
  const NOT_FOUND = { error: 'not_found' }
  assert.deepEqual(await w.view({ pid: P(1), name: '甲' }), NOT_FOUND)
  assert.deepEqual(await w.perm({ pid: P(1), name: '甲' }), NOT_FOUND)
  for (const send of [w.waiting, w.compact]) assert.deepEqual((await send({ pid: P(1), name: '甲' })).res, NOT_FOUND)
  assert.deepEqual(await w.avatar({ pid: P(1), name: '甲' }), NOT_FOUND)
  assert.ok((await w.view({ pid: P(2), name: '甲' })).id)
  assert.equal((await w.avatar({ name: '甲' })).partner_id, P(2), '只帶名字：現在叫這個名字的那位')
})

test('看畫面帶編號：視窗名要是那位目前的名字；寫下編號；改名後同一位再發起會結束舊的那筆', { skip }, async () => {
  const w = await world()
  await seed(w)
  for (const [label, name] of [['別人的名字', '乙'], ['舊名', '舊甲'], ['沒這個名字', '沒這位']]) {
    if (label === '舊名') await w.oldName(P(1), '舊甲')
    assert.deepEqual(await w.view({ pid: P(1), name }), { error: 'not_found' }, label)
  }
  assert.deepEqual(await w.view({ pid: P(1) }), { error: 'bad_request' }, '視窗名仍必填')
  assert.deepEqual(await w.views(), [])
  const rows = async () => (await w.views()).map(v => [v.window_name, v.partner_id, v.scope, v.status, v.end_reason])
  assert.ok((await w.view({ pid: P(1), name: '甲' })).id)
  assert.deepEqual(await rows(), [['甲', P(1), 'view', 'requested', null]])
  assert.equal((await w.call('asn_relay_term_view_pending', { p_node: PC })).requests[0].partner_id, P(1))
  // 打字是另一種：不結束看畫面那筆
  assert.ok((await w.view({ pid: P(1), name: '甲', scope: 'input' })).id)
  await w.rename(P(1), '甲改')
  assert.ok((await w.view({ pid: P(1), name: '甲改' })).id)
  assert.deepEqual(await rows(), [
    ['甲', P(1), 'view', 'ended', 'viewer_ended'], ['甲', P(1), 'input', 'requested', null], ['甲改', P(1), 'view', 'requested', null]])
  // 只帶名字：照上一版只看視窗名（改名前那筆打字不受影響）
  assert.ok((await w.view({ name: '甲改', scope: 'input' })).error === 'busy')
  // 帶編號、改名後的打字：先結束同一位舊的那筆，不會卡在上限
  assert.ok((await w.view({ pid: P(1), name: '甲改', scope: 'input' })).id)
  // 別的夥伴不受影響
  assert.ok((await w.view({ pid: P(2), name: '乙' })).id)
  assert.equal((await w.views()).filter(v => v.status === 'requested').length, 3)
})

test('權限框忙碌：帶編號時同一位夥伴改名前那筆未結案的也算；只帶名字照舊只看名字', { skip }, async () => {
  const w = await world()
  await seed(w)
  const BUSY = { error: 'busy' }
  assert.ok((await w.perm({ pid: P(1) })).id)
  await w.rename(P(1), '甲改')
  assert.deepEqual(await w.perm({ pid: P(1) }), BUSY)
  assert.ok((await w.perm({ pid: P(2) })).id, '別的夥伴不受影響')
  assert.ok((await w.perm({ name: '甲改' })).id, '只帶名字：和上一版一樣只看名字')
  // 只帶名字建的那筆，帶編號的呼叫用名字比得到
  await w.clear()
  await w.rename(P(1), '甲')
  assert.ok((await w.perm({ name: '甲' })).id)
  assert.deepEqual(await w.perm({ pid: P(1) }), BUSY)
})

test('頭像：每位夥伴每小時 5 次，用編號和用名字算在一起；移除照舊', { skip }, async () => {
  const w = await world()
  await seed(w)
  for (let i = 0; i < 3; i++) assert.equal((await w.avatar({ name: '甲' })).ok, true)
  assert.equal((await w.avatar({ pid: P(1) })).ok, true)
  assert.equal((await w.avatar({ pid: P(1), avatar: null })).ok, true)
  assert.deepEqual(await w.avatars(), [])
  assert.deepEqual(await w.avatar({ pid: P(1) }), { error: 'rate_limited' })
  assert.deepEqual(await w.avatar({ name: '甲' }), { error: 'rate_limited' })
  assert.deepEqual(await w.avatar({ pid: P(1), avatar: 'x' }), { error: 'bad_avatar' })
  assert.equal((await w.avatar({ pid: P(2) })).ok, true)
})

const SIGS = [...CHANGED.map(c => c[1]), ...SAME, 'public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz)',
  'public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text)']

test('函式支數與權限：舊簽章換掉、薄包裝留著；只有 service_role 能呼叫；重跑本張不多出同名函式', { skip }, async () => {
  const w = await world()
  await apply(w.db, F)
  const count = async name => (await w.q('select count(*)::int n from pg_proc where proname = $1', [name]))[0].n
  for (const [name, n] of [['asn_relay_term_view_start', 2], ['asn_relay_perm_req_create', 2], ['asn_relay_waiting_notice', 1],
    ['asn_relay_compact_notice', 1], ['asn_relay_set_partner_avatar', 1], ['partner_name_on', 1]]) {
    assert.equal(await count(name), n, name)
  }
  const can = async sig => (await w.q(`select has_function_privilege('anon', $1, 'execute') anon, has_function_privilege('authenticated', $1, 'execute') auth,
    has_function_privilege('service_role', $1, 'execute') svc`, [sig]))[0]
  for (const sig of SIGS) assert.deepEqual(await can(sig), { anon: false, auth: false, svc: true }, sig)
  const helper = await can('relay.partner_name_on(text, text)')
  assert.deepEqual([helper.anon, helper.auth], [false, false])
})

const snapshot = async db => (await db.query(`select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) d, p.proacl::text acl, p.prosecdef secdef, p.proconfig::text cfg
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('relay', 'public') and p.prokind = 'f' order by 1`)).rows

test('套用不改既有資料；回復後函式定義與權限和套用前相同、資料與欄位留著，可以再套回去', { skip }, async () => {
  const w = await world(f => f < F)
  await seed(w)
  assert.ok((await w.view({ name: '甲' })).id)
  assert.ok((await w.perm({ name: '甲' })).id)
  assert.ok((await w.avatar({ name: '乙' })).ok)
  const data = async () => ({
    views: (await w.q(`select to_jsonb(v) - 'partner_id' j from relay.term_views v order by id`)).map(r => r.j),
    perms: (await w.q(`select to_jsonb(p) - 'partner_id' j from relay.perm_requests p order by id`)).map(r => r.j),
    partners: await w.q('select * from relay.partners order by partner_id'),
  })
  const before = { fns: await snapshot(w.db), data: await data() }
  await apply(w.db, F)
  assert.deepEqual(await data(), before.data)
  const stored = async () => [(await w.q('select partner_id from relay.term_views order by id')).map(r => r.partner_id), (await w.q('select partner_id from relay.perm_requests order by id')).map(r => r.partner_id)]
  assert.deepEqual(await stored(), [[null], [null]], '舊列不回填')
  const applied = await snapshot(w.db)
  await w.clear()
  assert.ok((await w.view({ pid: P(1), name: '甲' })).id)
  assert.ok((await w.perm({ pid: P(1) })).id)
  const kept = await stored()
  await w.db.exec(down)
  assert.deepEqual(await snapshot(w.db), before.fns)
  assert.deepEqual(await stored(), kept, '回復不刪欄、記下的值還在')
  await w.clear()
  assert.ok((await w.view({ name: '甲', scope: null })).id, '回復後只帶名字照常')
  assert.ok((await w.perm({ name: '甲', short: true })).id)
  assert.equal((await w.waiting({ name: '甲' })).res.notify, 'sent')
  await apply(w.db, F)
  assert.deepEqual(await snapshot(w.db), applied)
})

closeAtEnd()
