// 群組「帶進來」也能登記已關閉（離線）的夥伴：20261206130000_group_own_partner.sql
// 背景：帶進來／建群組／一對一升級都用 relay.group_own_window 判斷成員鍵是不是呼叫者名下的視窗，最後一關 relay.room_key_ok 要求名單（relay.roster）有同名一列；
//   名單只有開著的視窗才有，關掉的視窗從名單消失，夥伴資料（relay.partners）卻還在，所以離線夥伴被擋成 bad_member。
//   擁有者 2026-12-06 裁示：離線夥伴也要能登記進群組（只是登記，不補傳訊息）。
// 做法：新增 relay.group_own_partner（成員鍵經 room_member_partner 換編號，夥伴要在呼叫者租戶、狀態 active 的節點上，沒封存），
//   relay.group_own_window 的最後一關改成「room_key_ok 或 group_own_partner」。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
// 拿掉修正會紅：group_own_window 換回舊本體 → 離線夥伴的放行案例紅；拿掉 n.tenant_id = p_tenant → 別租戶案例紅；拿掉封存檢查 → 兩個封存案例紅。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261206130000_group_own_partner.sql'
const PREV = '20261023170200_groups_p1a_actions.sql' // 本張之前最後一次定義 relay.group_own_window 的檔
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim().toLowerCase() // 整行註解不算

const OLD_TAIL = 'relay.room_key_ok(p_key, p_tenant);'
const NEW_TAIL = '(relay.room_key_ok(p_key, p_tenant) or relay.group_own_partner(p_key, p_tenant));'

test('靜態：回復檔的 group_own_window 逐字＝上一版；本張只把最後一關加上 group_own_partner', () => {
  assert.equal(files.filter(f => f.startsWith('20261206130000_')).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes('create or replace function relay.group_own_window('))
  assert.equal(defines.at(-1), PREV, 'group_own_window 本張之前最後一次定義')
  const prev = body(read(PREV), 'relay.group_own_window')
  assert.equal(body(down, 'relay.group_own_window'), prev, '回復檔逐字等於原文')
  assert.notEqual(squash(body(mig, 'relay.group_own_window')), squash(prev), '本張真的改了函式')
  assert.equal(squash(body(mig, 'relay.group_own_window')), squash(prev).replace(OLD_TAIL, NEW_TAIL), '只多最後一關的 or group_own_partner，其餘字一個不動')
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261206130000_group_own_partner_down\.sql/m)
})

test('靜態：兩邊都在交易內；新函式只有兩個參數、security definer、空 search_path、不開給 public／anon／authenticated；不碰表與資料', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /\bgrant\b|drop table|drop column|truncate|alter table|create table|delete from|update relay|insert into/i)
  }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 2, '只動兩支函式')
  assert.match(heads[0], /^create or replace function relay\.group_own_partner\(p_key text, p_tenant uuid\)\s+returns boolean language sql stable security definer set search_path to ''/i)
  assert.match(heads[1], /^create or replace function relay\.group_own_window\(p_key text, p_tenant uuid\)\s+returns boolean language sql stable security definer set search_path to ''/i)
  assert.ok(code(mig).includes('revoke all on function relay.group_own_partner(text, uuid) from public, anon, authenticated;'))
  // 新函式本體：租戶只用參數、節點要 active、名字換編號只走 room_member_partner、不自己比名字
  const fn = squash(body(mig, 'relay.group_own_partner'))
  for (const need of ['n.tenant_id = p_tenant', "n.status = 'active'", 'relay.room_member_partner(p_key)', 'relay.partner_archives', 'p_key !~ \'^~\'', "position('~' in p_key) > 1", 'char_length(p_key) between 3 and 120']) {
    assert.ok(fn.includes(need), need)
  }
  assert.doesNotMatch(fn, /current_name\s*=|to_agent\s*=|lower\(|\bp_(name|agent|window|target)\b/, '不自己拿名字比對')
  assert.doesNotMatch(fn.replace('a.tenant_id is not distinct from p_tenant', ''), /is not distinct from/, '節點租戶用等號：租戶空值一律不通過')
  // 回復：先換回 group_own_window，再 drop（順序不能反）
  const c = code(down)
  assert.ok(c.indexOf('create or replace function relay.group_own_window(') < c.indexOf('drop function relay.group_own_partner(text, uuid);'))
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', W2 = 'wrk9b3', Q2 = 'qqq3c4', REV = 'rev8d5'
const P = n => `p_${String(n).padStart(20, '0')}`
// 舊格式的封存鍵（n:節點/名字，名字當鍵）：後台已不再認它當鍵，但資料庫裡還有這種舊列；寫成固定字串，不在測試裡組鍵（#2479 守門）
const OLD_KEY_ARCHIVED = 'n:wrk9b2/封存舊鍵'
// 成員鍵（節點~視窗名）：固定字串樣板
const ON_PA = `${W1}~財務`              // 在線，有夥伴資料
const ON_NO_RECORD = `${W1}~在線無紀錄` // 在線，沒有夥伴資料（只在名單）
const OFF_A = `${W1}~離線甲`            // 離線，T1 的夥伴
const OFF_B = `${W1}~離線乙`
const OFF_C = `${W2}~離線丙`            // 離線，T1 另一台電腦的夥伴
const OFF_OTHER = `${Q2}~別租戶離線`    // 離線，T2 的夥伴
const OFF_ARCH_ID = `${W1}~封存編號`
const OFF_ARCH_OLD = `${W1}~封存舊鍵`
const OFF_REV = `${REV}~停用節點夥伴`
const RENAMED_OLD = `${W1}~改名前`
const RENAMED_NEW = `${W1}~改名後`
const VACATED = `${W1}~被讓出`
const NO_RECORD = `${W1}~查無此人`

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
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '擁有者的手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${W2}', '辦公室', 'k3', 'bell-w2', 'member', '${T1}', '${U1}', 'active', '辦公室電腦'),
      ('${Q2}', '財務室電腦', 'k4', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '電腦'),
      ('${REV}', '停用的電腦', 'k5', 'bell-rev', 'member', '${T1}', '${U1}', 'revoked', '電腦');
    -- 名單：只有開著的視窗才有一列
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '財務', 'claude', now()), ('${W1}', '在線無紀錄', 'claude', now()), ('${Q2}', '助理', 'claude', now());
    -- 夥伴資料：關掉的視窗也還在
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${P(1)}', '${T1}', '${W1}', '財務'), ('${P(2)}', '${T1}', '${W1}', '離線甲'), ('${P(3)}', '${T1}', '${W1}', '離線乙'),
      ('${P(4)}', '${T1}', '${W2}', '離線丙'), ('${P(5)}', '${T2}', '${Q2}', '別租戶離線'),
      ('${P(6)}', '${T1}', '${W1}', '封存編號'), ('${P(7)}', '${T1}', '${W1}', '封存舊鍵'),
      ('${P(8)}', '${T1}', '${REV}', '停用節點夥伴'),
      ('${P(9)}', '${T1}', '${W1}', '改名後'),
      ('${P(10)}', '${T1}', '${W1}', null);
    insert into relay.partner_names(partner_id, name) values ('${P(9)}', '改名前'), ('${P(10)}', '被讓出');`)
  return db
}
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const rpc = async (db, fn, args = {}) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const archive = (db, key, { tenant = T1, node = W1 } = {}) =>
  db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, '封存', $3)`, [tenant, key, node])
const makeRoom = async (db, ai = [], { user = U1, node = PHN } = {}) => {
  const g = await rpc(db, 'asn_relay_group_create', { p_user: user, p_node: node, p_name: '離線測試', p_ai: ai })
  assert.ok(g.id, JSON.stringify(g))
  return g.id
}
const addKeys = (db, room, keys, { user = U1, node = PHN } = {}) => rpc(db, 'asn_relay_group_ai_add', { p_user: user, p_node: node, p_room: room, p_keys: keys })
const members = async (db, room) => rows(db, `select member, partner_id, left_at from relay.room_members where room_id = $1 order by member`, [room])
const activeAi = async (db, room) => (await members(db, room)).filter(m => m.left_at === null && !m.member.startsWith('~')).map(m => m.member)
const own = (db, key, tenant) => rows(db, `select relay.group_own_partner($1, $2::uuid) r`, [key, tenant]).then(r => r[0].r)

test('實跑：離線的夥伴（名單沒有列、夥伴資料有）屬於自己的租戶 → 帶進來成功，成員存夥伴編號；只登記、不補傳訊息、不叫醒', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  const res = await addKeys(db, room, [OFF_A])
  assert.equal(res.added, 1, JSON.stringify(res))
  assert.deepEqual((await members(db, room)).filter(m => m.member === OFF_A).map(m => [m.partner_id, m.left_at]), [[P(2), null]], '成員存的是那位夥伴的編號（trigger 填）')
  assert.deepEqual(await rows(db, `select count(*)::int n from relay.roster where node = $1 and name = '離線甲'`, [W1]), [{ n: 0 }], '它確實不在名單裡')
  assert.deepEqual(await rows(db, `select from_kind, body from relay.room_messages where room_id = $1 order by seq`, [room]),
    [{ from_kind: 'system', body: '擁有者 把夥伴 離線甲 帶進了群組。' }], '只有一則系統訊息，沒有補傳任何訊息')
  assert.deepEqual(await rows(db, `select count(*)::int n from relay.room_wakes`), [{ n: 0 }], '不叫醒')
})

test('實跑：沒有夥伴資料、名單也沒有 → bad_member（member 就是傳進來的字串）；同一批裡有一個不合格，整批都不加', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.deepEqual(await addKeys(db, room, [NO_RECORD]), { error: 'bad_member', member: NO_RECORD })
  assert.deepEqual(await addKeys(db, room, [OFF_A, NO_RECORD, OFF_B]), { error: 'bad_member', member: NO_RECORD })
  assert.deepEqual(await activeAi(db, room), [], '前面合格的那位也沒加進去')
})

test('實跑：夥伴屬於別的租戶的節點 → bad_member；反過來也一樣；自己租戶的另一台電腦的離線夥伴可以', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.deepEqual(await addKeys(db, room, [OFF_OTHER]), { error: 'bad_member', member: OFF_OTHER })
  const room2 = await makeRoom(db, [], { user: U2, node: Q2 })
  assert.deepEqual(await addKeys(db, room2, [OFF_A], { user: U2, node: Q2 }), { error: 'bad_member', member: OFF_A }, '財務員也帶不走擁有者的離線夥伴')
  assert.equal((await addKeys(db, room2, [OFF_OTHER], { user: U2, node: Q2 })).added, 1, '自己的離線夥伴可以')
  assert.equal((await addKeys(db, room, [OFF_C])).added, 1, '同租戶另一台電腦的離線夥伴可以')
  assert.deepEqual(await activeAi(db, room), [OFF_C])
})

test('實跑：節點已停用（狀態不是 active）的夥伴 → bad_member', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.deepEqual(await addKeys(db, room, [OFF_REV]), { error: 'bad_member', member: OFF_REV })
})

test('實跑：已封存（夥伴編號當鍵）→ bad_member；取消封存後又可以', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.equal((await addKeys(db, room, [OFF_ARCH_ID])).added, 1, '封存之前可以')
  await db.exec(`update relay.room_members set left_at = now() where room_id = '${room}' and member = '${OFF_ARCH_ID}'`)
  await archive(db, P(6))
  assert.deepEqual(await addKeys(db, room, [OFF_ARCH_ID]), { error: 'bad_member', member: OFF_ARCH_ID })
  await db.exec(`delete from relay.partner_archives`)
  assert.equal((await addKeys(db, room, [OFF_ARCH_ID])).added, 1)
})

test('實跑：已封存（舊格式「n:節點/名字」鍵）→ bad_member；別的租戶封存同一把鍵不影響我', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  await archive(db, OLD_KEY_ARCHIVED, { tenant: T2, node: Q2 })
  assert.equal((await addKeys(db, room, [OFF_ARCH_OLD])).added, 1, '別租戶封存的鍵與我無關')
  await db.exec(`update relay.room_members set left_at = now() where room_id = '${room}' and member = '${OFF_ARCH_OLD}'`)
  await archive(db, OLD_KEY_ARCHIVED)
  assert.deepEqual(await addKeys(db, room, [OFF_ARCH_OLD]), { error: 'bad_member', member: OFF_ARCH_OLD })
})

test('實跑：名字被讓出（目前名字是空）、改名前的舊名都不放行；改名後的新名放行；同名換了新持有者就看新持有者有沒有封存', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.deepEqual(await addKeys(db, room, [VACATED]), { error: 'bad_member', member: VACATED }, '目前名字是空的夥伴對不到任何成員鍵')
  assert.deepEqual(await addKeys(db, room, [RENAMED_OLD]), { error: 'bad_member', member: RENAMED_OLD }, '7 天內的舊名也不認：只認目前的名字')
  assert.equal((await addKeys(db, room, [RENAMED_NEW])).added, 1)
  assert.deepEqual((await members(db, room)).filter(m => m.member === RENAMED_NEW).map(m => m.partner_id), [P(9)])
  // 同名換了新持有者：離線甲 讓出名字（目前名字空），P(11) 拿到同一個名字；成員鍵認的是新持有者
  await db.exec(`update relay.partners set current_name = null where partner_id = '${P(2)}';
                 insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P(11)}', '${T1}', '${W1}', '離線甲')`)
  assert.equal((await addKeys(db, room, [OFF_A])).added, 1)
  assert.deepEqual((await members(db, room)).filter(m => m.member === OFF_A).map(m => m.partner_id), [P(11)], '存的是新持有者的編號')
  await db.exec(`update relay.room_members set left_at = now() where member = '${OFF_A}'`)
  await archive(db, P(2)) // 舊持有者封存：不影響新持有者
  assert.equal((await addKeys(db, room, [OFF_A])).added, 1)
  await db.exec(`update relay.room_members set left_at = now() where member = '${OFF_A}'`)
  await archive(db, P(11)) // 新持有者封存：擋下
  assert.deepEqual(await addKeys(db, room, [OFF_A]), { error: 'bad_member', member: OFF_A })
})

test('實跑：在線的夥伴照舊通過——有夥伴資料與只在名單裡的都行（兩條路徑各自成立）', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.equal((await addKeys(db, room, [ON_PA, ON_NO_RECORD])).added, 2)
  assert.deepEqual(await activeAi(db, room), [ON_NO_RECORD, ON_PA].sort())
  assert.deepEqual(await rows(db, `select relay.room_key_ok($1, $2::uuid) a, relay.group_own_partner($1, $2::uuid) b`, [ON_NO_RECORD, T1]), [{ a: true, b: false }], '只在名單裡的走舊的那條')
  assert.deepEqual(await rows(db, `select relay.room_key_ok($1, $2::uuid) a, relay.group_own_partner($1, $2::uuid) b`, [OFF_A, T1]), [{ a: false, b: true }], '離線的走新的那條')
  assert.deepEqual(await rows(db, `select relay.room_key_ok($1, $2::uuid) a, relay.group_own_partner($1, $2::uuid) b`, [ON_PA, T1]), [{ a: true, b: true }], '在線又有夥伴資料：兩條都成立')
})

test('實跑：鍵的形狀不對一律拒絕——多個 ~ 的名字、空字串、~owner、~u:帳號、不含 ~、太長、太短', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  const tooLong = `${W1}~` + '長'.repeat(130) // 超過 120 字的鍵（刻意不是任何夥伴的名字）
  const bad = [`${W1}~a~b`, `${W1}~離線甲~x`, '', '~owner', `~u:${U1}`, '離線甲', W1, tooLong, 'a~', '~離線甲']
  for (const k of bad) assert.deepEqual(await addKeys(db, room, [k]), { error: 'bad_member', member: k }, JSON.stringify(k))
  assert.deepEqual(await activeAi(db, room), [])
  // 直接問新函式：同樣的形狀限制，租戶空值也不通過
  for (const k of bad) assert.equal(await own(db, k, T1), false, `直接問：${JSON.stringify(k)}`)
  assert.equal(await own(db, null, T1), false)
  assert.equal(await own(db, OFF_A, null), false, '租戶空值一律不通過')
  assert.equal(await own(db, OFF_A, T1), true)
  assert.equal(await own(db, OFF_A, T2), false, '換成別的租戶就不通過')
  // 名字裡剛好有 ~：拿第一個 ~ 之後整串當名字，沒有對應的夥伴資料就拒絕；有的話放行
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P(12)}', '${T1}', '${W1}', 'a~b')`)
  assert.equal(await own(db, `${W1}~a~b`, T1), true)
  assert.equal(await own(db, `${W1}~a`, T1), false)
  // 張數限制照舊：空、超過 10 個、null 仍是 bad_request（本張沒動）
  for (const keys of [[], Array(11).fill(OFF_A), null]) assert.deepEqual(await addKeys(db, room, keys), { error: 'bad_request' })
})

test('實跑：已是成員不重複加、同一批重複的只算一位；離開後可以加回來；成員上限照舊', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.equal((await addKeys(db, room, [OFF_A, OFF_A])).added, 1, '同一批重複的只加一次')
  assert.equal((await addKeys(db, room, [OFF_A])).added, 0, '已在群內的不重複加')
  assert.deepEqual(await rpc(db, 'asn_relay_group_ai_remove', { p_user: U1, p_node: PHN, p_room: room, p_key: OFF_A }), { ok: true }, '離線的夥伴也移得出去')
  assert.deepEqual(await activeAi(db, room), [])
  assert.equal((await addKeys(db, room, [OFF_A])).added, 1, '離開後可以再加回來')
  assert.deepEqual((await members(db, room)).filter(m => m.member === OFF_A).map(m => [m.partner_id, m.left_at]), [[P(2), null]])
  // 成員上限：真人 1 位＋離線甲 ＝ 2，上限 2 → 再加離線乙被擋
  const db2 = await boot()
  const room2 = await makeRoom(db2)
  await db2.exec(`update relay.rooms set member_cap = 2 where id = '${room2}'`)
  assert.deepEqual(await addKeys(db2, room2, [OFF_A, OFF_B]), { error: 'member_limit' })
  assert.deepEqual(await activeAi(db2, room2), [OFF_A], '上限之前的那位已加進去，之後的被擋')
})

test('實跑：建群組時帶離線夥伴 → 成功；帶別租戶的（或查無此人的）仍 bad_member 且不建群組', { skip }, async () => {
  const db = await boot()
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '建立時帶', p_ai: [OFF_A, ON_PA] })
  assert.ok(g.id, JSON.stringify(g))
  assert.deepEqual(await activeAi(db, g.id), [OFF_A, ON_PA].sort())
  assert.deepEqual((await members(db, g.id)).filter(m => m.member === OFF_A).map(m => m.partner_id), [P(2)])
  const before = (await rows(db, `select count(*)::int n from relay.rooms`))[0].n
  for (const k of [OFF_OTHER, NO_RECORD, OFF_REV]) {
    assert.deepEqual(await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '不該建', p_ai: [OFF_A, k] }), { error: 'bad_member', member: k })
  }
  assert.deepEqual(await rows(db, `select count(*)::int n from relay.rooms`), [{ n: before }], '失敗的都沒建出群組')
})

test('實跑：一對一升級時加離線夥伴 → 成功；加別租戶的仍 bad_member 且不建群組', { skip }, async () => {
  const db = await boot()
  const up = extra => rpc(db, 'asn_relay_group_upgrade', { p_user: U1, p_node: PHN, p_src_node: W1, p_src_agent: '財務', p_seed: 0, p_name: '升級', p_extra: extra })
  const g = await up([OFF_A, OFF_C])
  assert.ok(g.id, JSON.stringify(g))
  assert.deepEqual(await activeAi(db, g.id), [OFF_A, OFF_C, ON_PA].sort())
  assert.deepEqual((await members(db, g.id)).filter(m => m.member === OFF_C).map(m => m.partner_id), [P(4)])
  const before = (await rows(db, `select count(*)::int n from relay.rooms`))[0].n
  assert.deepEqual(await up([OFF_A, OFF_OTHER]), { error: 'bad_member', member: OFF_OTHER })
  assert.deepEqual(await rows(db, `select count(*)::int n from relay.rooms`), [{ n: before }])
})

test('實跑：新函式的權限——security definer、search_path 為空、不開給 public／anon／authenticated；group_own_window 的權限套用前後不變', { skip }, async () => {
  const db = await boot(), before = await boot(f => f < F)
  const meta = fn => rows(db, `select p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay' and p.proname = $1`, [fn])
  assert.deepEqual(await meta('group_own_partner'), [{ prosecdef: true, proconfig: ['search_path=""'] }])
  for (const role of ['public', 'anon', 'authenticated']) {
    assert.equal((await rows(db, `select has_function_privilege($1, 'relay.group_own_partner(text, uuid)', 'execute') v`, [role]))[0].v, false, role)
  }
  const acl = d => rows(d, `select p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay' and p.proname = 'group_own_window'`)
  assert.deepEqual(await acl(db), await acl(before), 'create or replace 沒有重設或新增權限')
  assert.deepEqual(await meta('group_own_window'), [{ prosecdef: true, proconfig: ['search_path=""'] }])
})

test('實跑：套回復檔——group_own_window 回到上一版（資料庫裡的函式本體逐字相同）、新函式不見、離線夥伴又回到 bad_member；已加進群組的留著；再套本張又恢復', { skip }, async () => {
  const db = await boot(), before = await boot(f => f < F)
  const room = await makeRoom(db)
  assert.equal((await addKeys(db, room, [OFF_A])).added, 1)
  const src = d => rows(d, `select p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'relay' and p.proname = 'group_own_window'`)
  assert.notDeepEqual(await src(db), await src(before), '套回復檔前：本張確實改了本體')
  await db.exec(down)
  assert.deepEqual(await src(db), await src(before), '回復後的本體與套用前逐字相同')
  assert.deepEqual(await rows(db, `select count(*)::int n from pg_proc where proname = 'group_own_partner'`), [{ n: 0 }])
  assert.deepEqual(await addKeys(db, room, [OFF_B]), { error: 'bad_member', member: OFF_B })
  assert.equal((await addKeys(db, room, [ON_PA])).added, 1, '在線的照舊')
  assert.deepEqual((await activeAi(db, room)), [OFF_A, ON_PA].sort(), '已經加進去的離線夥伴不動')
  await db.exec(mig)
  assert.equal((await addKeys(db, room, [OFF_B])).added, 1, '再套本張又恢復')
})
