// 夥伴編號同步收序號與三態（#2479 B7 第一部分）：20261130800000_partner_sync_seq_states.sql
// 靜態：回復檔的函式逐字等於上一版；權限與屬性；不動結構。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { useThenClose } from './_pglite_close.mjs'

const F = '20261130800000_partner_sync_seq_states.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const CORE = 'public.asn_relay_partner_sync_core'
const PREVIOUS = '20261130500000_roster_partner_id.sql'
const body = sql => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${CORE}(`)
  assert.ok(s >= 0, CORE)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

test('靜態：版本號沒撞；只換同步函式一支、只加一欄一索引；回復檔逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261130800000_')).length, 1)
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${CORE}(`))
  assert.equal(defines.at(-1), PREVIOUS, '本張之前最後一次定義')
  assert.equal(body(down), body(read(PREVIOUS)))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.equal(code(sql).match(/create or replace function/gi).length, 1)
    assert.doesNotMatch(code(sql), /drop |truncate|grant |revoke /i)
  }
  assert.deepEqual(code(mig).match(/^(alter table|create (unique )?index).*$/gim), [
    'alter table relay.partners add column if not exists new_key text;',
    'create unique index if not exists partners_node_new_key_uidx on relay.partners (node, new_key) where new_key is not null;',
  ])
  assert.doesNotMatch(code(down), /alter table|create (unique )?index/i, '欄位與索引保留')
  const head = sql => body(sql).split(/as \$function\$/i)[0]
  assert.equal(head(mig), head(read(PREVIOUS)), '簽章與屬性同上一版')
  const deletes = sql => body(sql).match(/delete from [a-z_.]+/gi)
  assert.deepEqual(deletes(mig), deletes(read(PREVIOUS)), '刪列的地方和上一版一樣')
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261130800000_partner_sync_seq_states_down\.sql/m)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const S = n => `sess-${String(n).padStart(4, '0')}-aaaa`
const K = n => `t_${String(n).padStart(20, '0')}`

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
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android', true),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true);`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const sync = (db, windows, node = PC) => one(db, `public.asn_relay_partner_sync($1, $2::jsonb)`, [node, JSON.stringify(windows)])
const roster = (db, names) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [PC, JSON.stringify(names.map(name => ({ name, status: 'idle', engine: 'claude' })))])
// 不帶序號的一筆（目前版本）
const old = (name, s, partnerId) => ({ name, ...(s ? { session_id: S(s) } : {}), ...(partnerId ? { partner_id: partnerId } : {}) })
// 帶序號的一筆（新做法）
const e = (seq, name, s, extra = {}) => ({ seq, ...old(name, s), ...extra })
// 序號 → 回來的夥伴編號
const ids = r => Object.fromEntries(r.partners.map(p => [p.seq, p.partner_id]))
const first = r => r.partners[0].partner_id
const partner = (db, id, node, name, tenant = T1) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)`, [id, tenant, node, name])
const row = async (db, id) => (await rows(db, `select current_name, current_session from relay.partners where partner_id = $1`, [id]))[0]
const nameOf = async (db, id) => (await row(db, id))?.current_name ?? null
const oldNames = async (db, id) => (await rows(db, `select name from relay.partner_names where partner_id = $1 order by name`, [id])).map(r => r.name)
const history = (db, id) => rows(db, `select session_id, ended_at is null as open from relay.partner_sessions where partner_id = $1 order by session_id`, [id])
const count = async db => (await rows(db, `select count(*)::int c from relay.partners`))[0].c

// 隨機的夥伴編號換成出現順序、時間換成固定字，才能比兩個資料庫
const normalize = value => {
  const seen = new Map()
  return JSON.parse(JSON.stringify(value)
    .replace(/p_[0-9a-f]{20}/g, id => { if (!seen.has(id)) seen.set(id, `P${seen.size + 1}`); return seen.get(id) })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(\+\d\d:\d\d|Z)/g, 'T'))
}

test('不帶 seq：回應、夥伴、對話紀錄、舊名在套用前後相同（new_partner 亂填也一樣）', { skip }, async () => {
  const run = async db => {
    const out = []
    const send = async (label, windows) => out.push({
      label,
      r: await sync(db, windows),
      partners: await rows(db, `select current_name, current_session, partner_id from relay.partners order by current_name nulls last, current_session nulls last`),
      sessions: await rows(db, `select s.session_id, p.current_name, s.ended_at is null as open from relay.partner_sessions s join relay.partners p using (partner_id) order by 1, 2 nulls last, 3`),
      names: await rows(db, `select n.name, p.current_name from relay.partner_names n join relay.partners p using (partner_id) order by 1, 2 nulls last`),
    })
    await send('第一次', [old('甲', 1), old('乙', 2)])
    await send('同名換對話', [old('甲', 3), old('乙', 2)])
    await send('改名', [old('丙', 3), old('乙', 2)])
    await send('新視窗在前、舊視窗改用別名', [old('丙', 4), old('丁', 3)])
    await send('亂填 new_partner', [{ ...old('丁', 5), new_partner: true }, { ...old('戊'), new_partner: '亂填' }])
    await send('帶去重鑰匙與亂填的鑰匙', [{ ...old('戊'), new_partner: true, new_key: K(1) }, { ...old('己'), new_partner: true, new_key: K(1) }, { ...old('丁', 5), new_key: '亂填' }])
    await send('沒有對話編號重送', [old('戊'), old('己')])
    await send('同名跳過與讓出', [old('重', 6), old('重', 7), { released: true, session_id: S(2) }, old('', 5)])
    // 目前對話那一段紀錄已結束的夥伴帶宣告
    await partner(db, P(1), PC, '庚')
    await db.query(`update relay.partners set current_session = $2 where partner_id = $1`, [P(1), S(8)])
    await db.query(`insert into relay.partner_sessions(partner_id, session_id, ended_at) values ($1, $2, now())`, [P(1), S(8)])
    await send('宣告', [{ ...old('庚', 8, P(1)), new_partner: true }, old('丁', 5)])
    return normalize(out)
  }
  const before = await run(await boot(f => f < F))
  const after = await run(await boot())
  assert.ok(before.every(x => x.r.partners.every(p => !('seq' in p))))
  assert.deepEqual(after, before)
})

test('序號跟著那一筆：濾掉壞列、同名與同一段對話整組跳過、宣告先處理之後仍對得上', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('原本', 9)]))
  const r = await sync(db, [
    e(50, '甲', 1),
    e(0, ''),
    e(2, '重', 2), e(3, '重', 3),
    e(4, '乙', 4),
    e(5, '丙', 5), e(6, '丁', 5),
    e(7, '戊'),
    e(8, '己', null, { partner_id: A }),
  ])
  assert.deepEqual(r.dropped, [''])
  assert.equal(r.partners[0].seq, 8, '前提：回應順序和送出順序不同')
  assert.deepEqual(r.partners.map(p => [p.seq, p.name]).sort((a, b) => a[0] - b[0]), [[4, '乙'], [7, '戊'], [8, '己'], [50, '甲']])
  assert.equal(ids(r)[8], A)
  for (const p of r.partners) assert.equal(await nameOf(db, p.partner_id), p.name, `序號 ${p.seq}`)
})

test('新做法回應每列都有 seq：丟掉、跳過、讓出名字混在同一批，沒回的列整列不出現', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('原本', 9)]))
  const batch = [
    old('沒帶序號', 10), old('沒帶序號也沒對話'), { ...old('原本', 9), partner_id: A },
    { seq: '1', name: '序號是字串' }, { seq: null, name: '序號是空值' }, { seq: 100, name: '序號超界' },
    e(2, '三態不是布林', null, { new_partner: 'true' }), e(3, '三態互斥', null, { new_partner: true, partner_id: A }),
    e(4, ''), e(5, '字'.repeat(61), 11), 7, { seq: 6 },
    { released: true, session_id: S(12) },
    e(20, '重', 2), e(21, '重', 3), e(22, '同段甲', 4), e(23, '同段乙', 4),
    e(30, '收下', 5), e(31, '收下沒對話'), e(32, '收下宣告', null, { partner_id: A }),
  ]
  // 第一次發新編號、第二次同一批重送（帶對話的用對話認回）
  for (const round of [1, 2]) {
    const r = await sync(db, batch)
    assert.ok(r.partners.every(p => Number.isInteger(p.seq)), `第 ${round} 次：${JSON.stringify(r.partners)}`)
    assert.deepEqual(r.partners.map(p => p.seq).sort((a, b) => a - b), [30, 31, 32], `第 ${round} 次`)
    assert.ok(r.dropped.length > 0, '前提：真的有列被丟掉')
  }
  // 唯一帶 seq 的那筆被丟掉，其餘沒帶：仍是新做法，一列都不回
  for (const only of [e(0, ''), { seq: 'x', name: '壞' }]) {
    assert.deepEqual((await sync(db, [only, old('原本', 9), old('另一位')])).partners, [], JSON.stringify(only))
  }
})

test('帶 seq：沒宣告、確定是新的、宣告後台不認得的編號，都不用名字認舊夥伴', { skip }, async () => {
  const cases = [
    ['兩欄都沒有', {}], ['確定是新的', { new_partner: true }], ['new_partner 是 false', { new_partner: false }],
    ['宣告不存在的', { partner_id: P(99) }], ['宣告別台的', { partner_id: P(3) }], ['宣告格式錯的', { partner_id: 'p_xyz' }],
  ]
  for (const [label, extra] of cases) {
    for (const session of [2, null]) await useThenClose(await boot(), async db => {
      await partner(db, P(3), OTHER, '別', T2)
      const A = first(await sync(db, [old('甲', 1)]))
      const r = await sync(db, [e(0, '甲', session, extra)])
      const B = ids(r)[0]
      const tag = `${label}／對話 ${session}`
      assert.ok(B && B !== A && B !== P(3), tag)
      assert.deepEqual(await row(db, B), { current_name: '甲', current_session: session ? S(session) : null }, tag)
      assert.deepEqual(await history(db, B), session ? [{ session_id: S(session), open: true }] : [], tag)
      // 舊的那位：讓出名字、舊名記下；列、目前對話、對話紀錄都還在
      assert.deepEqual(await row(db, A), { current_name: null, current_session: S(1) }, tag)
      assert.deepEqual(await oldNames(db, A), ['甲'], tag)
      assert.deepEqual(await history(db, A), [{ session_id: S(1), open: true }], tag)
      assert.equal(await count(db), 3, tag)
      assert.equal(await one(db, `relay.partner_resolve($1, '甲')`, [PC]), B, tag)
    })
  }
})

test('帶 seq：同一段對話仍是同一位（改名照記）；確定是新的重送不會多發一位', { skip }, async () => {
  for (const extra of [{}, { new_partner: true }, { partner_id: P(99) }]) {
    const db = await boot()
    const A = first(await sync(db, [old('甲', 1)]))
    assert.equal(ids(await sync(db, [e(0, '乙', 1, extra)]))[0], A)
    assert.deepEqual([await nameOf(db, A), await oldNames(db, A), await count(db)], ['乙', ['甲'], 1])
    const B = ids(await sync(db, [e(0, '丙', 2, extra)]))[0]
    assert.equal(ids(await sync(db, [e(0, '丙', 2, extra)]))[0], B)
    assert.equal(await count(db), 2)
  }
})

test('帶 seq：認得的宣告就是那位，名字與對話都換了也一樣', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('甲', 1)]))
  assert.equal(ids(await sync(db, [e(0, '乙', 2, { partner_id: A })]))[0], A)
  assert.deepEqual(await row(db, A), { current_name: '乙', current_session: S(2) })
  assert.equal(await count(db), 1)
})

test('帶 seq：宣告被接班併掉的舊編號，用對話認到前任；對話也認不到就發新的', { skip }, async () => {
  const db = await boot()
  await partner(db, P(1), PC, '前任')
  await roster(db, ['新窗'])
  const fresh = ids(await sync(db, [e(0, '新窗', 1)]))[0]
  assert.equal((await one(db, `public.asn_relay_partner_succeed($1::uuid, $2, $3, $4, $5)`, [U1, PC, P(1), PC, '新窗'])).ok, true)
  assert.equal(await row(db, fresh), undefined, '前提：併掉了')
  assert.equal(ids(await sync(db, [e(0, '新窗', 1, { partner_id: fresh })]))[0], P(1))
  const B = ids(await sync(db, [e(0, '新窗', 2, { partner_id: fresh })]))[0]
  assert.ok(B && B !== P(1) && B !== fresh)
})

test('帶 seq：同一輪舊視窗改名、新視窗用舊名，不論先後都先記改名，群組成員跟著舊夥伴', { skip }, async () => {
  for (const reverse of [false, true]) {
    const db = await boot()
    const A = first(await sync(db, [old('甲', 1)]))
    await db.query(`insert into relay.rooms(id, tenant_id, name, created_by) values ('room1', $1, '群', $2)`, [T1, `${PH}~sender`])
    await db.query(`insert into relay.room_members(room_id, member, display_name, role) values ('room1', $1, '甲', 'member')`, [`${PC}~甲`])
    const batch = [e(0, '甲', 2, { new_partner: true }), e(1, '乙', 1)]
    const got = ids(await sync(db, reverse ? [...batch].reverse() : batch))
    assert.equal(got[1], A, `reverse=${reverse}`)
    assert.ok(got[0] && got[0] !== A)
    assert.deepEqual([await nameOf(db, A), await nameOf(db, got[0]), await oldNames(db, A)], ['乙', '甲', ['甲']])
    assert.deepEqual(await rows(db, `select member from relay.room_members where room_id = 'room1'`), [{ member: `${PC}~乙` }])
  }
})

test('帶 seq：兩個視窗互換名字，各自跟著對話', { skip }, async () => {
  const db = await boot()
  const r0 = ids(await sync(db, [e(0, '甲', 1), e(1, '乙', 2)]))
  const r = ids(await sync(db, [e(0, '乙', 1), e(1, '甲', 2)]))
  assert.deepEqual(r, r0)
  assert.deepEqual([await nameOf(db, r[0]), await nameOf(db, r[1])], ['乙', '甲'])
})

test('沒有對話編號的條目：第一次帶 seq 同步是新編號（舊列與頭像留著），之後宣告就延續', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('成員')]))
  await db.query(`update relay.partners set avatar = 'data:image/png;base64,QUJD', avatar_updated_at = now() where partner_id = $1`, [A])
  const B = ids(await sync(db, [e(0, '成員')]))[0]
  assert.ok(B !== A)
  assert.equal(ids(await sync(db, [e(0, '成員', null, { partner_id: B })]))[0], B)
  assert.equal(await count(db), 2)
  assert.equal((await rows(db, `select avatar is not null as kept from relay.partners where partner_id = $1`, [A]))[0].kept, true)
})

test('帶 seq：序號或三態格式不對只丟那一筆，不讓任何夥伴讓出名字；名字壞的照舊讓出', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('甲', 1)]))
  const bad = [
    {}, { seq: '1' }, { seq: null }, { seq: -1 }, { seq: 100 }, { seq: 1.5 },
    { seq: 1, new_partner: 'true' }, { seq: 1, new_partner: 1 }, { seq: 1, new_partner: null },
    { seq: 1, new_partner: true, partner_id: A },
  ]
  for (const extra of bad) {
    const tag = JSON.stringify(extra)
    const r = await sync(db, [e(99, '好'), { name: '壞', session_id: S(1), ...extra }])
    assert.deepEqual([r.partners.map(p => p.seq), r.dropped], [[99], ['壞']], tag)
    assert.deepEqual(await row(db, A), { current_name: '甲', current_session: S(1) }, tag)
  }
  // 整份只有格式不對的 seq：仍是新做法，什麼都不做
  assert.deepEqual(await sync(db, [{ seq: 'x', name: '甲', session_id: S(2) }]), { partners: [], dropped: ['甲'] })
  assert.equal(await nameOf(db, A), '甲')
  await sync(db, [e(99, '好'), e(1, '', 1)])
  assert.equal(await nameOf(db, A), null)
})

// 目前對話是 1、但那一段紀錄已結束的兩位；另一位用來當同一批裡認得的宣告
async function ended(db) {
  for (const [id, name] of [[P(1), '甲'], [P(2), '乙'], [P(3), '丙']]) await partner(db, id, PC, name)
  await db.query(`update relay.partners set current_session = $2 where partner_id = $1`, [P(1), S(1)])
  for (const id of [P(1), P(3)]) {
    await db.query(`insert into relay.partner_sessions(partner_id, session_id, ended_at) values ($1, $2, '2020-01-01T00:00:00Z')`, [id, S(1)])
  }
}
const open = async (db, id) => (await history(db, id)).find(r => r.session_id === S(1)).open

test('宣告者自己那段已結束的紀錄重開；別人的那段不動', { skip }, async () => {
  const db = await boot()
  await ended(db)
  await sync(db, [e(0, '甲', 1, { partner_id: P(1) })])
  assert.deepEqual([await open(db, P(1)), await open(db, P(3))], [true, false])
  assert.equal((await rows(db, `select ended_at = '2020-01-01T00:00:00Z' as kept from relay.partner_sessions where partner_id = $1`, [P(3)]))[0].kept, true)
})

test('重開只做在認得的宣告：同一批別人宣告、宣告不認得、不帶 seq 都維持已結束', { skip }, async () => {
  const cases = [
    ['同一批是別人宣告', [e(0, '甲', 1), e(1, '乙', 9, { partner_id: P(2) })]],
    ['宣告不認得', [e(0, '甲', 1, { partner_id: P(99) }), e(1, '乙', 9, { partner_id: P(2) })]],
    ['不帶 seq', [old('甲', 1, P(1))]],
  ]
  for (const [label, batch] of cases) await useThenClose(await boot(), async db => {
    await ended(db)
    await db.query(`delete from relay.partner_sessions where partner_id = $1`, [P(3)])
    const r = await sync(db, batch)
    assert.equal(r.partners.find(p => p.partner_id === P(1))?.partner_id, P(1), `${label}：前提，這個視窗認給 P1`)
    assert.equal(await open(db, P(1)), false, label)
  })
})

const fresh = (seq, name, key, s) => e(seq, name, s, { new_partner: true, new_key: K(key) })
const keyOf = async (db, id) => (await rows(db, `select new_key from relay.partners where partner_id = $1`, [id]))[0].new_key
const everything = async db => ({
  partners: await rows(db, `select partner_id, node, current_name, current_session, new_key from relay.partners order by partner_id`),
  names: await rows(db, `select partner_id, name from relay.partner_names order by 1, 2`),
  sessions: await rows(db, `select partner_id, session_id, ended_at is null as open from relay.partner_sessions order by 1, 2`),
})

test('沒有對話編號的列連送兩次只有一位；名字只在第一次讓出', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('成員')]))
  const B = ids(await sync(db, [fresh(0, '成員', 1)]))[0]
  assert.ok(B !== A)
  assert.equal(await keyOf(db, B), K(1))
  const once = await everything(db)
  for (const again of [2, 3]) {
    assert.equal(ids(await sync(db, [fresh(0, '成員', 1)]))[0], B, `第 ${again} 次`)
    assert.deepEqual(await everything(db), once, `第 ${again} 次`)
  }
  assert.equal(await count(db), 2)
  // 之後宣告編號：照常是同一位，鑰匙留著
  assert.equal(ids(await sync(db, [e(0, '成員', null, { partner_id: B, new_key: K(1) })]))[0], B)
  assert.deepEqual([await count(db), await keyOf(db, B)], [2, K(1)])
})

test('兩欄都沒帶、帶 new_key，連送兩次只有一位（new_partner 是 false、宣告不認得也一樣）', { skip }, async () => {
  for (const extra of [{}, { new_partner: false }, { partner_id: P(99) }]) {
    for (const session of [null, 3]) {
      const db = await boot()
      const tag = `${JSON.stringify(extra)}／對話 ${session}`
      const send = async () => ids(await sync(db, [e(0, '成員', session, { ...extra, new_key: K(1) })]))[0]
      const B = await send()
      assert.equal(await keyOf(db, B), K(1), tag)
      const once = await everything(db)
      assert.equal(await send(), B, tag)
      assert.deepEqual(await everything(db), once, tag)
      assert.equal(await count(db), 1, tag)
    }
  }
  // 兩欄都沒帶與確定是新的，同一把鑰匙互認
  const db = await boot()
  const X = ids(await sync(db, [e(0, '甲', null, { new_key: K(1) })]))[0]
  assert.equal(ids(await sync(db, [fresh(0, '甲', 1)]))[0], X)
  // 沒帶鑰匙的照舊每次發新的
  const a = ids(await sync(db, [e(0, '乙')]))[0]
  assert.ok(ids(await sync(db, [e(0, '乙')]))[0] !== a)
})

test('同一個 new_key 但認得到宣告或對話時，以認到的為準', { skip }, async () => {
  for (const extra of [{}, { new_partner: true }]) {
    const db = await boot()
    const X = ids(await sync(db, [e(0, '甲', null, { new_key: K(1) })]))[0]
    const Z = first(await sync(db, [old('乙', 5)]))
    const owner = async () => [await keyOf(db, X), await keyOf(db, Z), await nameOf(db, X), await count(db)]
    // 認得到對話
    assert.equal(ids(await sync(db, [e(0, '乙', 5, { ...extra, new_key: K(1) })]))[0], Z)
    assert.deepEqual(await owner(), [K(1), null, '甲', 2])
    // 認得到宣告（new_partner: true 不能和合格的宣告並存）
    if (!extra.new_partner) {
      assert.equal(ids(await sync(db, [e(0, '丙', null, { partner_id: Z, new_key: K(1) })]))[0], Z)
      assert.deepEqual(await owner(), [K(1), null, '甲', 2])
      assert.equal(await nameOf(db, Z), '丙')
    }
    // 對話認不到才輪到鑰匙
    assert.equal(ids(await sync(db, [e(0, '甲', 6, { ...extra, new_key: K(1) })]))[0], X)
    assert.deepEqual(await history(db, X), [{ session_id: S(6), open: true }])
  }
})

test('同一批同一把鑰匙：認得到宣告或對話的列照認到的處理，只有靠鑰匙的列要唯一', { skip }, async () => {
  for (const claimed of [true, false]) {
    for (const reverse of [false, true]) {
      const db = await boot()
      const tag = `claimed=${claimed} reverse=${reverse}`
      const X = ids(await sync(db, [e(0, '甲', null, { new_key: K(1) })]))[0]
      const Z = first(await sync(db, [old('乙', 5)]))
      const known = claimed ? e(0, '乙', null, { partner_id: Z, new_key: K(1) }) : e(0, '乙', 5, { new_key: K(1) })
      const send = batch => sync(db, reverse ? [...batch].reverse() : batch)
      // 一列認得到、一列靠鑰匙：兩列都回
      assert.deepEqual(ids(await send([known, e(1, '甲', null, { new_key: K(1) })])), { 0: Z, 1: X }, tag)
      // 一列認得到、兩列靠鑰匙：只回認得到的那列，其他什麼都不寫
      const before = await everything(db)
      assert.deepEqual(ids(await send([known, e(1, '丁', null, { new_key: K(1) }), e(2, '戊', 9, { new_key: K(1) })])), { 0: Z }, tag)
      assert.deepEqual(await everything(db), before, tag)
    }
  }
})

test('靠鑰匙認回：名字掛在別位身上就不改名、不讓任何人讓出；沒人用就照改名記下', { skip }, async () => {
  const db = await boot()
  const X = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  const Y = first(await sync(db, [old('乙')]))
  const before = await everything(db)
  assert.equal(ids(await sync(db, [fresh(0, '乙', 1)]))[0], X)
  assert.deepEqual(await everything(db), before)
  assert.equal(ids(await sync(db, [fresh(0, '丙', 1)]))[0], X)
  assert.deepEqual([await nameOf(db, X), await oldNames(db, X), await nameOf(db, Y), await oldNames(db, Y)], ['丙', ['甲'], '乙', []])
  // 名字被別位拿走（自己現在沒有名字）之後重送：不搶回
  const Z = ids(await sync(db, [e(0, '丙', 7)]))[0]
  const taken = await everything(db)
  assert.equal(ids(await sync(db, [fresh(0, '丙', 1)]))[0], X)
  assert.deepEqual(await everything(db), taken)
  assert.deepEqual([await nameOf(db, X), await nameOf(db, Z)], [null, '丙'])
})

test('靠鑰匙認回之後帶了對話編號：同一位記下對話，之後用對話認得', { skip }, async () => {
  const db = await boot()
  const X = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  assert.equal(ids(await sync(db, [fresh(0, '甲', 1, 3)]))[0], X)
  assert.deepEqual(await row(db, X), { current_name: '甲', current_session: S(3) })
  assert.deepEqual(await history(db, X), [{ session_id: S(3), open: true }])
  assert.equal(ids(await sync(db, [e(0, '乙', 3)]))[0], X)
  assert.equal(await count(db), 1)
})

test('對話認到別位時以對話為準：鑰匙不搬、原持有者不動', { skip }, async () => {
  const db = await boot()
  const X = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  const Z = first(await sync(db, [old('乙', 5)]))
  assert.equal(ids(await sync(db, [fresh(0, '乙', 1, 5)]))[0], Z)
  assert.deepEqual([await keyOf(db, X), await keyOf(db, Z), await nameOf(db, X), await count(db)], [K(1), null, '甲', 2])
})

test('本批已被別列認走（宣告或對話）的那一位，不用鑰匙給第二列；鑰匙仍只屬於原本那位', { skip }, async () => {
  for (const claimed of [true, false]) {
    for (const reverse of [false, true]) {
      const db = await boot()
      const X = ids(await sync(db, [fresh(0, '甲', 1, 3)]))[0]
      const owner = claimed ? e(0, '甲', null, { partner_id: X }) : e(0, '甲', 3)
      const batch = [owner, fresh(1, '乙', 1)]
      const got = ids(await sync(db, reverse ? [...batch].reverse() : batch))
      const tag = `claimed=${claimed} reverse=${reverse}`
      assert.equal(got[0], X, tag)
      assert.ok(got[1] && got[1] !== X, tag)
      assert.deepEqual([await keyOf(db, X), await keyOf(db, got[1]), await nameOf(db, X), await nameOf(db, got[1])], [K(1), null, '甲', '乙'], tag)
    }
  }
})

test('同一批兩列都靠同一把鑰匙：整組跳過、什麼都不寫，其他列照常（有沒有帶 new_partner 都一樣）', { skip }, async () => {
  const db = await boot()
  const X = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  await sync(db, [old('乙')])
  const before = await everything(db)
  const plain = (seq, name, key) => e(seq, name, null, { new_key: K(key) })
  const r = await sync(db, [fresh(0, '乙', 1), plain(1, '甲', 1), fresh(2, '丙', 2), fresh(3, '丁', 2), plain(4, '戊', 3), plain(5, '己', 3)])
  assert.deepEqual(r, { partners: [] })
  assert.deepEqual(await everything(db), before)
  const mixed = ids(await sync(db, [plain(0, '甲', 1), plain(1, '庚', 4), fresh(2, '辛', 4), e(3, '壬')]))
  assert.deepEqual(Object.keys(mixed), ['0', '3'])
  assert.equal(mixed[0], X)
})

test('不帶 seq 的請求不看也不存鑰匙', { skip }, async () => {
  const db = await boot()
  const X = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  const Y = first(await sync(db, [{ ...old('乙'), new_partner: true, new_key: K(1) }]))
  assert.ok(Y !== X)
  assert.equal(await keyOf(db, Y), null)
})

test('鑰匙按節點分開：別台同一把鑰匙是另一位', { skip }, async () => {
  const db = await boot()
  const a = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  const b = ids(await sync(db, [fresh(0, '甲', 1)], PH))[0]
  assert.ok(a !== b)
  assert.deepEqual([await keyOf(db, a), await keyOf(db, b)], [K(1), K(1)])
  assert.equal(ids(await sync(db, [fresh(0, '甲', 1)], PH))[0], b)
  await assert.rejects(db.query(`update relay.partners set node = $2, current_name = null where partner_id = $1`, [b, PC]), /partners_node_new_key_uidx/, '同一台一把鑰匙只准一位')
})

test('鑰匙格式不對只丟那一筆，不讓任何夥伴讓出名字', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('甲', 1)]))
  const bad = [P(1), 't_' + 'a'.repeat(19), 't_' + 'a'.repeat(21), 't_' + 'A'.repeat(20), 't_' + 'g'.repeat(20), '', 7, null]
  for (const new_key of bad) {
    for (const new_partner of [true, false]) {
      const tag = `${JSON.stringify(new_key)} ${new_partner}`
      const r = await sync(db, [e(99, '好'), e(1, '壞', 1, { new_partner, new_key })])
      assert.deepEqual([r.partners.map(p => p.seq), r.dropped], [[99], ['壞']], tag)
      assert.deepEqual(await row(db, A), { current_name: '甲', current_session: S(1) }, tag)
    }
  }
})

test('鑰匙已發過的那一列先處理：舊視窗改名、新視窗用舊名，不論先後群組成員都跟著舊夥伴', { skip }, async () => {
  for (const state of [{ new_partner: true }, {}]) {
    for (const reverse of [false, true]) {
      const db = await boot()
      const tag = `${JSON.stringify(state)} reverse=${reverse}`
      const keyed = (seq, name, key) => e(seq, name, null, { ...state, new_key: K(key) })
      const X = ids(await sync(db, [keyed(0, '甲', 1)]))[0]
      await db.query(`insert into relay.rooms(id, tenant_id, name, created_by) values ('room1', $1, '群', $2)`, [T1, `${PH}~sender`])
      await db.query(`insert into relay.room_members(room_id, member, display_name, role) values ('room1', $1, '甲', 'member')`, [`${PC}~甲`])
      const batch = [keyed(0, '甲', 2), keyed(1, '乙', 1)]
      const got = ids(await sync(db, reverse ? [...batch].reverse() : batch))
      assert.equal(got[1], X, tag)
      assert.deepEqual([await nameOf(db, X), await nameOf(db, got[0])], ['乙', '甲'], tag)
      assert.deepEqual(await rows(db, `select member from relay.room_members where room_id = 'room1'`), [{ member: `${PC}~乙` }], tag)
    }
  }
})

test('清理照舊：太久沒回報的夥伴整筆刪掉，鑰匙一起消失，之後同一把鑰匙發新的一位', { skip }, async () => {
  const db = await boot()
  const X = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  const purge = (await rows(db, `select command from cron.job where command like '%delete from relay.partners %'`))[0].command
  await db.exec(purge)
  assert.equal(await count(db), 1, '前提：剛回報的不刪')
  await db.query(`update relay.partners set updated_at = now() - interval '181 days'`)
  await db.exec(purge)
  assert.equal(await count(db), 0)
  const Y = ids(await sync(db, [fresh(0, '甲', 1)]))[0]
  assert.ok(Y !== X)
  assert.equal(await keyOf(db, Y), K(1))
})

test('權限與簽章：仍只有一支、只有同一批角色能叫', { skip }, async () => {
  const acl = async db => rows(db, `select pg_get_function_identity_arguments(oid) args, prosecdef, proconfig::text config, proacl::text acl
    from pg_proc where proname = 'asn_relay_partner_sync_core'`)
  const before = await acl(await boot(f => f < F))
  const after = await acl(await boot())
  assert.equal(after.length, 1)
  assert.deepEqual(after, before)
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await rows(db, `select has_function_privilege($1, 'public.asn_relay_partner_sync_core(text, jsonb)', 'EXECUTE') p`, [role]))[0].p, false, role)
  }
})

test('回復檔實跑：照上一版認人、回應沒有 seq；欄位與鑰匙保留；可再套回；migration 重跑不出錯', { skip }, async () => {
  const db = await boot()
  const A = first(await sync(db, [old('甲', 1)]))
  const X = ids(await sync(db, [fresh(0, '乙', 1)]))[0]
  await db.exec(down)
  const r = await sync(db, [e(0, '甲', 2)])
  assert.deepEqual(r, { partners: [{ name: '甲', partner_id: A }] })
  await sync(db, [fresh(0, '丙', 2)])
  assert.deepEqual(await rows(db, `select partner_id from relay.partners where new_key is not null`), [{ partner_id: X }])
  await db.exec(mig)
  await db.exec(mig)
  assert.ok(ids(await sync(db, [e(0, '甲', 3)]))[0] !== A)
  assert.equal(ids(await sync(db, [fresh(0, '乙', 1)]))[0], X)
})

closeAtEnd()
