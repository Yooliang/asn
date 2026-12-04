// #2479 B6 群組成員與叫醒紀錄存夥伴編號、群組回應帶編號：20261204110000_room_partner_id.sql
// 只加不刪：relay.room_members、relay.room_wakes 各多一欄 partner_id（可空、沒有預設值，舊寫法不帶也行）；
// 寫入時由資料庫依成員鍵（節點~視窗名）經 relay.partner_resolve 算一次，之後改名不重算；沒有夥伴資料的視窗留空。
// 成員清單與「我的成員」多帶 partner_id（同租戶才帶；外部帳號的讀者拿不到）；舊欄位逐字不變。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import crypto from 'node:crypto'

closeAtEnd()
const F = '20261204110000_room_partner_id.sql'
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
// 本張改寫的函式 → 本張之前最後一次定義它的檔
const PREVIOUS = {
  'relay.room_members_view': '20261025000000_room_member_presence.sql',
  'public.asn_relay_group_list': '20261023170100_groups_p1a_rooms.sql',
}

test('靜態：回復檔改回去的兩支函式逐字＝上一版；本張只多 partner_id 那幾處', () => {
  assert.equal(files.filter(f => f.startsWith('20261204110000_')).length, 1, '版本號沒撞')
  for (const [name, file] of Object.entries(PREVIOUS)) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`))
    assert.equal(defines.at(-1), file, `${name} 本張之前最後一次定義`)
    assert.equal(squash(body(down, name)), squash(body(read(file), name)), name)
  }
  const view = squash(body(mig, 'relay.room_members_view')), viewPrev = squash(body(read(PREVIOUS['relay.room_members_view']), 'relay.room_members_view'))
  assert.equal(view.replace(" || jsonb_strip_nulls(jsonb_build_object('partner_id', x.pid))", '').replace(', coalesce(m.partner_id, relay.room_member_partner(m.member)) as pid', ''), viewPrev)
  const list = squash(body(mig, 'public.asn_relay_group_list')), listPrev = squash(body(read(PREVIOUS['public.asn_relay_group_list']), 'public.asn_relay_group_list'))
  assert.equal(list.replace(" || jsonb_strip_nulls(jsonb_build_object('partner_id', coalesce(rm.partner_id, relay.room_member_partner(rm.member))))", ''), listPrev)
})

test('靜態：兩邊都在交易內；函式都是 security definer 加空 search_path；結構只加欄位、不刪列不轉換；新函式不給 anon／authenticated', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 5)
  for (const h of heads) assert.match(h, /security definer\s+set search_path (to ''|to '')/i, h)
  assert.doesNotMatch(code(mig), /drop table|drop column|truncate|delete from|update relay\.|primary key|grant [^;]*to (anon|authenticated|public)/i)
  assert.deepEqual([...code(mig).matchAll(/^alter table (\S+) add column if not exists (\w+ \w+);$/gm)].map(m => `${m[1]} ${m[2]}`), ['relay.room_members partner_id text', 'relay.room_wakes partner_id text'])
  for (const fn of ['relay.room_member_partner(text)', 'relay.room_members_fill_partner()', 'relay.room_wakes_fill_partner()']) assert.ok(mig.includes(`revoke all on function ${fn} from public, anon, authenticated;`), fn)
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261204110000_room_partner_id_down\.sql/m)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 ='11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PH = 'phn7a1', W1 = 'wrk9b2', W2 = 'wrk9b3', Q2 = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const [PA, PB, PCC, PN] = [P(1), P(2), P(3), P(4)]
const A = `${W1}~財務`, B = `${W1}~管理`, C = `${W2}~財務`, N = `${W1}~新人`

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
      ('${PH}', '擁有者的手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${W2}', '辦公室', 'k3', 'bell-w2', 'member', '${T1}', '${U1}', 'active', '辦公室電腦'),
      ('${Q2}', '財務室電腦', 'k4', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '電腦');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '財務', 'claude', now()), ('${W1}', '管理', 'claude', now()),
      ('${W2}', '財務', 'claude', now()), ('${W1}', '新人', 'claude', now()), ('${Q2}', '助理', 'claude', now());
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PA}', '${T1}', '${W1}', '財務'), ('${PB}', '${T1}', '${W1}', '管理'), ('${PCC}', '${T1}', '${W2}', '財務');`)
  return db
}
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const rpc = async (db, fn, args = {}) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const sha = c => crypto.createHash('sha256').update(c).digest('hex')
const makeRoom = async (db, ai = [A, B, C, N]) => {
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PH, p_name: '標示', p_ai: ai })
  assert.ok(g.id, JSON.stringify(g))
  return g.id
}
const membersAs = (db, room, { node = PH, signed = U1 } = {}) => rpc(db, 'asn_relay_group_members', { p_node: node, p_agent: null, p_room: room, p_owner: false, p_signed_user: signed })
const listAs = (db, { node = PH, signed = U1 } = {}) => rpc(db, 'asn_relay_group_list', { p_node: node, p_owner: false, p_signed_user: signed })
const byKey = (members, key) => members.find(m => m.key === key)
const stored = async db => Object.fromEntries((await rows(db, `select member, partner_id from relay.room_members order by member`)).map(r => [r.member, r.partner_id]))
const dropPid = members => members.map(({ partner_id, ...rest }) => rest)

test('實跑：兩張表多一欄 partner_id（可空、沒有預設值）；舊寫法不帶這一欄照樣寫得進去', { skip }, async () => {
  const db = await boot()
  for (const t of ['room_members', 'room_wakes']) {
    const c = await rows(db, `select data_type, is_nullable, column_default from information_schema.columns where table_schema = 'relay' and table_name = $1 and column_name = 'partner_id'`, [t])
    assert.deepEqual(c, [{ data_type: 'text', is_nullable: 'YES', column_default: null }], t)
  }
  const room = await makeRoom(db, [])
  await db.query(`insert into relay.room_wakes (room_id, target, from_tenant) values ($1, '~owner', $2)`, [room, T2])
  assert.deepEqual(await rows(db, `select partner_id from relay.room_wakes`), [{ partner_id: null }])
})

test('實跑：成員寫入時由資料庫依成員鍵算夥伴編號；同名在兩台各是各的；沒有夥伴資料的視窗與真人留空', { skip }, async () => {
  const db = await boot()
  await makeRoom(db)
  assert.deepEqual(await stored(db), { [`~u:${U1}`]: null, [A]: PA, [B]: PB, [C]: PCC, [N]: null })
})

test('實跑：視窗名剛好長得像別人的夥伴編號，不會被當成那位的編號（名字不是編號）', { skip }, async () => {
  const db = await boot()
  const lookalike = 'wrk9b2~p_00000000000000000001' // 視窗名剛好等於 PA 這個編號的字串
  await db.exec(`insert into relay.roster(node, name, engine, seen_at) values ('${W1}', '${PA}', 'claude', now())`)
  await makeRoom(db, [lookalike])
  assert.equal((await stored(db))[lookalike], null)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P(9)}', '${T1}', '${W1}', '${PA}'); delete from relay.room_members`)
  await makeRoom(db, [lookalike])
  assert.equal((await stored(db))[lookalike], P(9), '用名字找得到的是名字那位自己的編號，不是名字內容那個編號的人')
})

test('實跑：成員清單多帶 partner_id（視窗才帶、真人沒有）；其餘欄位與套用前逐字相同', { skip }, async () => {
  const db = await boot(), before = await boot(f => f < F)
  const room = await makeRoom(db), roomBefore = await makeRoom(before)
  const now = (await membersAs(db, room)).members, old = (await membersAs(before, roomBefore)).members
  assert.deepEqual(Object.fromEntries(now.filter(m => m.partner_id).map(m => [m.key, m.partner_id])), { [A]: PA, [B]: PB, [C]: PCC })
  assert.ok(!('partner_id' in byKey(now, N)), '沒有夥伴資料的視窗不帶')
  assert.ok(!('partner_id' in now.find(m => m.member_kind === 'human')), '真人不帶')
  assert.deepEqual(dropPid(now), old, '舊欄位逐字不變，舊用戶端多一個鍵會略過')
})

test('實跑：改名後仍是同一位（存的編號不跟著名字變）；沒存的舊列用現在的名字現查', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  const renamed = `${W1}~財務二`
  await db.exec(`update relay.partners set current_name = '財務二' where partner_id = '${PA}';
                 update relay.room_members set member = '${renamed}' where member = '${A}'`)
  assert.equal(byKey((await membersAs(db, room)).members, renamed).partner_id, PA)
  await db.exec(`update relay.room_members set partner_id = null where member = '${renamed}'`)
  assert.equal(byKey((await membersAs(db, room)).members, renamed).partner_id, PA, '舊列沒存編號：照名字現查，查得到同一位')
})

test('實跑：離開又加回來會重算夥伴編號（原本沒有夥伴資料的視窗之後有了）', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db)
  assert.equal((await stored(db))[N], null)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PN}', '${T1}', '${W1}', '新人');
                 update relay.room_members set left_at = now() where member = '${N}'`)
  assert.equal((await stored(db))[N], null, '只是離開不重算')
  await db.query(`select relay.group_add_ai($1, $2, $3::uuid, 'manual', 0)`, [room, N, U1])
  assert.equal((await stored(db))[N], PN)
})

test('實跑：我的成員（group_list 的 mine＝這台電腦的視窗）多帶 partner_id，其餘欄位逐字不變；手機看自己的只有真人', { skip }, async () => {
  const db = await boot(), before = await boot(f => f < F)
  await makeRoom(db); await makeRoom(before)
  const asW1 = { node: W1, signed: null }
  const mine = (await listAs(db, asW1)).rooms[0].mine, old = (await listAs(before, asW1)).rooms[0].mine
  assert.deepEqual(Object.fromEntries(mine.filter(m => m.partner_id).map(m => [m.member, m.partner_id])), { [A]: PA, [B]: PB })
  assert.deepEqual(mine.map(m => m.member).sort(), [A, B, N].sort(), '這台電腦的三個視窗；沒有夥伴資料的那個不帶 partner_id')
  assert.deepEqual(dropPid(mine), old)
  assert.deepEqual(dropPid((await listAs(db)).rooms[0].mine), (await listAs(before)).rooms[0].mine)
  assert.deepEqual(dropPid((await listAs(db, asW1)).rooms[0].members), (await listAs(before, asW1)).rooms[0].members)
})

test('實跑：套回復檔——回應回到沒有 partner_id、trigger 與輔助函式拿掉、欄位與已存的編號保留；之後加成員照常', { skip }, async () => {
  const db = await boot(), before = await boot(f => f < F)
  const room = await makeRoom(db), roomBefore = await makeRoom(before)
  await db.exec(down)
  assert.deepEqual((await membersAs(db, room)).members, (await membersAs(before, roomBefore)).members)
  assert.deepEqual((await listAs(db, { node: W1, signed: null })).rooms[0].mine, (await listAs(before, { node: W1, signed: null })).rooms[0].mine)
  assert.deepEqual(await rows(db, `select count(*)::int n from pg_trigger where tgname in ('room_members_fill_partner', 'room_wakes_fill_partner')`), [{ n: 0 }])
  assert.deepEqual(await rows(db, `select count(*)::int n from pg_proc where proname in ('room_member_partner', 'room_members_fill_partner', 'room_wakes_fill_partner')`), [{ n: 0 }])
  assert.equal((await stored(db))[A], PA, '已存的編號不刪')
  await db.query(`select relay.group_add_ai($1, $2, $3::uuid, 'manual', 0)`, [room, `${W1}~管理二`, U1])
  assert.equal((await stored(db))[`${W1}~管理二`], null)
})

test('實跑：外部帳號的讀者拿不到別人的夥伴編號；叫醒紀錄存編號、額度計算照舊', { skip }, async () => {
  const db = await boot()
  const room = await makeRoom(db, [A, N])
  const code = 'code-' + crypto.randomBytes(8).toString('hex')
  const inv = await rpc(db, 'asn_relay_group_invite_create', { p_user: U1, p_node: PH, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: sha(code) })
  assert.ok(!inv.error, JSON.stringify(inv))
  const acc = await rpc(db, 'asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: sha(code) })
  assert.ok(!acc.error, JSON.stringify(acc))
  const ext = await membersAs(db, room, { node: Q2, signed: U2 })
  assert.doesNotMatch(JSON.stringify(ext), /"partner_id"|p_[0-9a-f]{20}/, '外部讀者的清單裡掃不到夥伴編號')
  // 別的帳號點名我的視窗：叫醒紀錄記下那位的編號；每位每群組每小時 10 次的額度照舊
  const wake = () => db.query(`select relay.room_wake_filter($1, $2::uuid, $3::uuid, array[$4, $5]) r`, [room, T2, T1, A, N]).then(r => r.rows[0].r)
  for (let i = 0; i < 10; i++) assert.deepEqual(await wake(), [])
  assert.deepEqual(await wake(), [A, N], '第 11 次起被額度擋下')
  assert.deepEqual(await rows(db, `select distinct target, partner_id from relay.room_wakes order by target`), [{ target: A, partner_id: PA }, { target: N, partner_id: null }].sort((x, y) => (x.target < y.target ? -1 : 1)))
})
