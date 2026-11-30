// 收信函式回收、寄雙方的夥伴編號；視窗收信可用夥伴編號指定自己（#2479 B1）：20261130300000_inbox_partner_id.sql
// 靜態：回復檔的函式逐字等於上一版；新簽章的權限；不動資料表與資料列。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈（含寄信當下記夥伴編號的 trigger），套到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261130300000_inbox_partner_id.sql'
const DIR = new URL('../supabase/migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../sql/rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
// 函式名 → [上一版簽章, 本張簽章]
const SIGS = {
  asn_relay_inbox: ['text, text[]', 'text, text[]'],
  asn_relay_inbox_agent: ['text, text', 'text, text, text'],
  asn_relay_inbox_peek: ['text, text', 'text, text, text'],
  asn_relay_ack_agent: ['text, text, uuid[]', 'text, text, uuid[], text'],
}

test('靜態：回復檔的四支函式逐字＝上一版；兩邊都在交易內、各簽章重設權限；不動資料表與資料列', () => {
  assert.equal(files.filter(f => f.startsWith('20261130300000_')).length, 1, '版本號沒撞')
  const notice = read('20261111100000_notice_center.sql')
  for (const name of ['public.asn_relay_inbox', 'public.asn_relay_inbox_agent', 'public.asn_relay_inbox_peek']) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`))
    assert.equal(defines.at(-1), '20261111100000_notice_center.sql', `${name} 本張之前最後一次定義`)
    assert.equal(body(down, name), body(notice, name), name)
  }
  // ack_agent 上一版是 irori_ 名字建的、之後整批改名（20261023040000）
  const ackOld = body(read('20261020000200_relay_functions.sql'), 'public.irori_relay_ack_agent').replaceAll('irori_relay_', 'asn_relay_')
  assert.equal(body(down, 'public.asn_relay_ack_agent'), ackOld)
  for (const [sql, i] of [[mig, 1], [down, 0]]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    for (const [name, sigs] of Object.entries(SIGS)) {
      assert.ok(sql.includes(`revoke all on function public.${name}(${sigs[i]}) from public, anon, authenticated;`), `${name} revoke`)
      assert.ok(sql.includes(`grant execute on function public.${name}(${sigs[i]}) to service_role;`), `${name} grant`)
      const b = body(sql, `public.${name}`)
      assert.match(b.slice(0, b.indexOf('$function$')), /security definer\s+set search_path to ''/i, name)
    }
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ''), /(drop|create|alter|truncate) (table|column|index|policy|trigger)|delete from|insert into|grant [^;]*to (anon|authenticated|public)/i)
  }
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261130300000_inbox_partner_id_down\.sql$/m)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const A = P(1), B = P(2), C = P(3), SENDER = P(4), FOREIGN = P(5), SIBLING = P(6), MISSING = P(99)
const M = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

async function boot(include = f => f <= F) {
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
  for (const f of files.filter(include)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');`)
  return db
}

const partner = (db, id, node, name, tenant = T1) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)`, [id, tenant, node, name])
const rename = (db, id, name) => db.query(`update relay.partners set current_name = $2 where partner_id = $1`, [id, name])
// 走真的 insert：收、寄雙方的夥伴編號由寄信 trigger 記上
const mail = (db, n, toAgent, { to = PC, from = PH, fromAgent = 'sender', tenant = T1 } = {}) =>
  db.query(`insert into relay.messages(id, tenant_id, from_node, from_agent, to_node, to_agent, body, created_at)
    values ($1, $2, $3, $4, $5, $6, $7, timestamptz '2026-11-30 00:00:00Z' + make_interval(secs => $8))`,
    [M(n), tenant, from, fromAgent, to, toAgent, `信 ${n}`, n])
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const inbox = db => one(db, `public.asn_relay_inbox('${PC}')`)
const byName = (db, name, node = PC) => one(db, `public.asn_relay_inbox_agent($1, $2)`, [node, name])
const byId = (db, id, { node = PC, agent = null } = {}) => one(db, `public.asn_relay_inbox_agent($1, $2, $3)`, [node, agent, id])
const peekName = (db, name) => one(db, `public.asn_relay_inbox_peek($1, $2)`, [PC, name])
const peekId = (db, id, node = PC) => one(db, `public.asn_relay_inbox_peek($1, null, $2)`, [node, id])
const ackName = (db, name, ids) => one(db, `public.asn_relay_ack_agent($1, $2, $3::uuid[])`, [PC, name, ids])
const ackId = (db, id, ids, { node = PC, agent = null } = {}) => one(db, `public.asn_relay_ack_agent($1, $2, $3::uuid[], $4)`, [node, agent, ids, id])
const ids = list => list.map(m => m.id)
const state = async db => (await db.query(`select id, delivered_at is not null d, acked_at is not null a from relay.messages order by id`)).rows
const strip = m => { const { to_partner_id: _t, from_partner_id: _f, ...rest } = m; return rest }

// 甲：收信節點的夥伴 A；寄件夥伴在手機；同節點另一位 SIBLING；別台節點 FOREIGN
async function seed(db) {
  await partner(db, SENDER, PH, 'sender')
  await partner(db, A, PC, '甲')
  await partner(db, SIBLING, PC, '丙')
  await partner(db, FOREIGN, OTHER, '甲', T2)
  await mail(db, 1, '甲')
  await mail(db, 2, '丙')
  await mail(db, 3, null)
  await mail(db, 4, '沒登記的視窗', { fromAgent: '沒登記的寄件人' })
  await mail(db, 5, '甲', { to: OTHER, from: OTHER, fromAgent: 'x', tenant: T2 })
}

test('沒帶夥伴編號：收信、看信、確認（含舊名 irori_ 轉呼叫）在套用前後相同，只多兩個欄位', { skip }, async () => {
  const run = async db => {
    await seed(db)
    return {
      node: await inbox(db),
      excluded: await one(db, `public.asn_relay_inbox($1, $2::text[])`, [PC, ['甲']]),
      agent: await byName(db, '甲'),
      unknown: await byName(db, '沒這個名字'),
      empty: await byName(db, ''),
      peek: await peekName(db, '甲'),
      peekEmpty: await peekName(db, ''),
      wrapInbox: await one(db, `public.irori_relay_inbox_agent($1, $2)`, [PC, '甲']),
      wrapPeek: await one(db, `public.irori_relay_inbox_peek($1, $2)`, [PC, '甲']),
      ackOther: await ackName(db, '丙', [M(1)]),
      ackEmpty: await ackName(db, '', [M(1)]),
      ack: await ackName(db, '甲', [M(1), M(2), M(3), M(5)]),
      wrapAck: await one(db, `public.irori_relay_ack_agent($1, $2, $3::uuid[])`, [PC, '丙', [M(2)]]),
      state: await state(db),
    }
  }
  const before = await run(await boot(f => f < F))
  const after = await run(await boot())
  assert.deepEqual(before.agent.map(m => m.id), [M(1)], '套用前真的收得到')
  assert.deepEqual([before.ackOther, before.ackEmpty, before.ack, before.wrapAck], [0, 0, 1, 1])
  for (const m of before.node) assert.ok(!('to_partner_id' in m) && !('from_partner_id' in m))
  const same = {
    ...after,
    node: after.node.map(strip), excluded: after.excluded.map(strip), agent: after.agent.map(strip), wrapInbox: after.wrapInbox.map(strip),
    peek: { ...after.peek, messages: after.peek.messages.map(strip) },
    wrapPeek: { ...after.wrapPeek, messages: after.wrapPeek.messages.map(strip) },
  }
  assert.deepEqual(same, before)
})

test('三支讀信函式回收、寄雙方的夥伴編號；信上沒記的是 null', { skip }, async () => {
  const db = await boot()
  await seed(db)
  const pick = list => Object.fromEntries(list.map(m => [m.id, [m.to_partner_id, m.from_partner_id]]))
  assert.deepEqual(pick(await inbox(db)), { [M(1)]: [A, SENDER], [M(2)]: [SIBLING, SENDER], [M(3)]: [null, SENDER], [M(4)]: [null, null] })
  assert.deepEqual(pick(await byName(db, '甲')), { [M(1)]: [A, SENDER] })
  assert.deepEqual(pick((await peekName(db, '甲')).messages), { [M(1)]: [A, SENDER] })
  const none = (await byName(db, '沒登記的視窗'))[0]
  assert.ok('to_partner_id' in none && 'from_partner_id' in none, '沒有編號時欄位仍在')
  assert.deepEqual([none.to_partner_id, none.from_partner_id], [null, null])
})

test('用夥伴編號收：改名前寄到舊名的信照樣收到、看得到、確認得掉；舊名換人用也不會拿走', { skip }, async () => {
  const db = await boot()
  await seed(db)
  await rename(db, A, '甲改名')
  await partner(db, B, PC, '甲') // 舊名給另一位用
  await mail(db, 6, '甲')
  await mail(db, 7, '甲改名')
  assert.deepEqual(ids(await byName(db, '甲改名')), [M(7)], '依名字收：拿不到寄到舊名的那封')
  assert.deepEqual(ids(await byId(db, A)), [M(1), M(7)])
  assert.deepEqual(ids(await byId(db, A, { agent: '丙' })), [M(1), M(7)], '有帶編號時名字參數不看')
  const peek = await peekId(db, A)
  assert.equal(peek.count, 2)
  assert.deepEqual(ids(peek.messages), [M(1), M(7)])
  assert.deepEqual([peek.messages[0].to_partner_id, peek.messages[0].from_partner_id], [A, SENDER])
  assert.deepEqual(ids(await byId(db, B)), [M(6)], '舊名的新主人只收寄給自己的')
  assert.equal(await ackId(db, B, [M(1), M(7)]), 0, '別位夥伴的信確認不掉')
  assert.equal(await ackId(db, A, [M(1), M(2), M(3), M(5), M(6), M(7)], { agent: '丙' }), 2)
  assert.deepEqual((await state(db)).filter(s => s.a).map(s => s.id), [M(1), M(7)])
  assert.deepEqual(await byId(db, A), [])
})

test('用夥伴編號收：信上沒記收件夥伴的，經名字解析出口現查；別台節點的信不算', { skip }, async () => {
  const db = await boot()
  await partner(db, SENDER, PH, 'sender')
  await mail(db, 1, '晚認') // 寄信當下後台還不認得這個名字
  await mail(db, 2, '別的名字')
  await partner(db, C, PC, '晚認')
  assert.deepEqual((await inbox(db)).map(m => m.to_partner_id), [null, null])
  assert.deepEqual(ids(await byId(db, C)), [M(1)])
  assert.equal((await peekId(db, C)).count, 1)
  assert.equal(await ackId(db, C, [M(1), M(2)]), 1)
  // 信上記的是這位夥伴、但收件節點是別台：呼叫節點收不到
  await mail(db, 3, '晚認', { to: PH })
  await db.query(`update relay.messages set to_partner_id = $1 where id = $2`, [C, M(3)])
  assert.deepEqual(await byId(db, C), [])
  assert.equal(await ackId(db, C, [M(3)]), 0)
})

test('夥伴編號不屬於呼叫節點或不存在：回 not_found（確認回 -1），信的狀態不動', { skip }, async () => {
  const db = await boot()
  await seed(db)
  const before = await state(db)
  for (const [label, id, node] of [['別台的夥伴', FOREIGN, PC], ['同租戶別台', SENDER, PC], ['不存在', MISSING, PC], ['空字串', '', PC], ['換了呼叫節點', A, PH]]) {
    assert.deepEqual(await byId(db, id, { node, agent: '甲' }), { error: 'not_found' }, label)
    assert.deepEqual(await peekId(db, id, node), { error: 'not_found' }, label)
    assert.equal(await ackId(db, id, [M(1), M(5)], { node, agent: '甲' }), -1, label)
  }
  assert.deepEqual(await state(db), before)
})

test('權限與簽章：每支只有一個簽章、只給 service_role；共用判斷函式不開放', { skip }, async () => {
  const db = await boot()
  const can = async (role, sig) => (await db.query(`select has_function_privilege($1, $2, 'EXECUTE') p`, [role, sig])).rows[0].p
  for (const [name, [, sig]] of Object.entries(SIGS)) {
    assert.equal((await db.query(`select count(*)::int c from pg_proc where proname = $1`, [name])).rows[0].c, 1, `${name} 只有一個簽章`)
    for (const [role, want] of [['service_role', true], ['anon', false], ['authenticated', false]]) {
      assert.equal(await can(role, `public.${name}(${sig})`), want, `${role} ${name}`)
    }
  }
  for (const role of ['anon', 'authenticated']) assert.equal(await can(role, 'relay.mail_of_partner(text, text, text, text)'), false, role)
})

test('回復檔實跑：套 down 後回到上一版簽章、舊呼叫照常、沒有新欄位；可再套回；migration 重跑不出錯', { skip }, async () => {
  const db = await boot()
  await seed(db)
  await db.exec(down)
  for (const [name, [sig]] of Object.entries(SIGS)) {
    const rows = (await db.query(`select pg_get_function_identity_arguments(oid) a from pg_proc where proname = $1`, [name])).rows
    assert.equal(rows.length, 1, name)
    assert.equal((await db.query(`select has_function_privilege('service_role', 'public.${name}(${sig})', 'EXECUTE') p`)).rows[0].p, true, name)
  }
  const old = await byName(db, '甲')
  assert.deepEqual(ids(old), [M(1)])
  assert.ok(!('to_partner_id' in old[0]) && !('from_partner_id' in old[0]))
  assert.equal((await one(db, `public.irori_relay_inbox_peek($1, $2)`, [PC, '甲'])).count, 1)
  assert.equal(await ackName(db, '丙', [M(2)]), 1)
  assert.equal((await db.query(`select count(*)::int c from pg_proc where proname = 'mail_of_partner'`)).rows[0].c, 0)
  await db.exec(mig)
  await db.exec(mig)
  assert.deepEqual(ids(await byId(db, A)), [M(1)])
})

closeAtEnd()
