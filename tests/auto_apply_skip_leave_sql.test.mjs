// #2501 migration 20261129100000_auto_apply_skip_leave.sql：asn_relay_room_auto_apply 加 p_skip_leave boolean default false。
// 1. 靜態：只動這一支函式；本文除了「離開那段包在 p_skip_leave 判斷裡」之外與上一版逐字相同；授權屬性不變；舊兩參數簽名被 drop（不留重載）；回復腳本是上一版原文。
// 2. 實跑（pglite；沒裝略過）：p_skip_leave=true → 合規新視窗入群，原本自動入群、這次不在名單的成員資格與已讀位置不變；
//    不帶參數／false → 與改之前的定義逐字相同（回應與資料）；舊 Edge 的兩參數具名呼叫在新函式上照常；回復腳本換回舊行為。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../supabase/migrations/20261129100000_auto_apply_skip_leave.sql')
const down = read('../supabase/sql/rollback/20261129100000_auto_apply_skip_leave_down.sql')
const prevSrc = read('../supabase/migrations/20261020000200_relay_functions.sql') // 上一版（當時叫 irori_relay_room_auto_apply，後來只改名）

const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', sql.toLowerCase().indexOf('as $function$', i))
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const norm = s => s.replace(/\s+/g, ' ').trim()
const prevFn = fnOf(prevSrc, 'irori_relay_room_auto_apply').replace('public.irori_relay_room_auto_apply', 'public.asn_relay_room_auto_apply')

test('靜態：只換 asn_relay_room_auto_apply 一支；不動資料表；drop 舊兩參數簽名；授權只給 service_role', () => {
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate/i)
  assert.match(c, /drop function if exists public\.asn_relay_room_auto_apply\(text, jsonb\);/)
  assert.match(c, /revoke all on function public\.asn_relay_room_auto_apply\(text, jsonb, boolean\) from public, anon, authenticated;/)
  assert.match(c, /grant execute on function public\.asn_relay_room_auto_apply\(text, jsonb, boolean\) to service_role;/)
  assert.match(c, /^begin;$/m)
  assert.match(c, /^commit;$/m)
})

test('靜態：屬性（security definer、search_path）與上一版相同，新參數放最後且預設 false', () => {
  const head = f => norm(f.split('AS $function$')[0])
  const h = head(fnOf(mig, 'asn_relay_room_auto_apply'))
  assert.ok(h.includes('p_node text, p_joins jsonb, p_skip_leave boolean default false'))
  assert.equal(h.replace(', p_skip_leave boolean default false', ''), head(prevFn))
})

test('靜態：本文只差「離開那段包進 p_skip_leave 判斷」，加入那段一個字沒動', () => {
  const body = f => norm(f.split('AS $function$')[1])
  const wrapped = body(fnOf(mig, 'asn_relay_room_auto_apply'))
  const unwrapped = wrapped.replace(' if not coalesce(p_skip_leave, false) then ', ' ').replace(' end if; return jsonb_build_object', ' return jsonb_build_object')
  assert.equal(unwrapped, body(prevFn))
})

test('靜態：回復腳本的函式與上一版原文逐字相同（連簽名），drop 掉三參數簽名', () => {
  assert.equal(norm(fnOf(down, 'asn_relay_room_auto_apply')), norm(prevFn))
  assert.match(code(down), /drop function if exists public\.asn_relay_room_auto_apply\(text, jsonb, boolean\);/)
  assert.match(code(down), /^begin;$/m)
  assert.match(code(down), /^commit;$/m)
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()

async function boot(apply = true) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active');
    create table relay.roster(node text, name text, primary key (node, name));
    create table relay.rooms(id text primary key, last_seq bigint default 0, archived_at timestamptz, tenant_id uuid, auto_prefixes text[] default '{}');
    create table relay.room_members(room_id text, member text, role text, read_seq bigint, joined_via text, left_at timestamptz, joined_at timestamptz default now(), primary key (room_id, member));
    insert into relay.nodes(id) values ('H'), ('Z');
    insert into relay.rooms(id, last_seq, auto_prefixes) values ('g', 10, array['A','B','N']);
    insert into relay.roster(node, name) values ('H', 'A1'), ('H', 'B1'), ('H', 'N1'), ('Z', 'A1');
    insert into relay.room_members(room_id, member, role, read_seq, joined_via) values
      ('g', 'H~B1', 'member', 3, 'auto'),       -- 原本自動入群，這次不在名單
      ('g', 'H~OLD', 'member', 4, 'auto'),      -- 原本自動入群，這次不在名單
      ('g', 'H~man', 'member', 5, 'manual'),    -- 手動加入
      ('g', 'Z~A1', 'member', 6, 'auto');       -- 別的節點`)
  await db.exec(prevFn) // 改之前的定義
  if (apply) await db.exec(mig)
  return db
}
const apply = async (db, joins, ...rest) => {
  const sql = rest.length
    ? 'select public.asn_relay_room_auto_apply($1, $2::jsonb, $3::boolean) r'
    : 'select public.asn_relay_room_auto_apply($1, $2::jsonb) r'
  return (await db.query(sql, ['H', JSON.stringify(joins), ...rest])).rows[0].r
}
const dump = async db => (await db.query('select member, read_seq::int, joined_via, left_at is not null as left from relay.room_members order by member')).rows
const NEW = [{ room: 'g', name: 'A1' }, { room: 'g', name: 'N1' }] // 合規的新視窗 A1、N1；B1、OLD 這次不在名單

test('實跑：p_skip_leave=true → 新視窗自動入群；原本自動入群、這次不在名單的成員資格與已讀位置都不變', { skip }, async () => {
  const db = await boot()
  const r = await apply(db, NEW, true)
  assert.deepEqual(r, { added: 2, left: 0 })
  assert.deepEqual(await dump(db), [
    { member: 'H~A1', read_seq: 10, joined_via: 'auto', left: false },
    { member: 'H~B1', read_seq: 3, joined_via: 'auto', left: false },
    { member: 'H~N1', read_seq: 10, joined_via: 'auto', left: false },
    { member: 'H~OLD', read_seq: 4, joined_via: 'auto', left: false },
    { member: 'H~man', read_seq: 5, joined_via: 'manual', left: false },
    { member: 'Z~A1', read_seq: 6, joined_via: 'auto', left: false },
  ])
})

test('實跑：不帶參數 → 與改之前的定義逐字相同（回應與資料），B1、OLD 照常標離開', { skip }, async () => {
  const was = await boot(false), now = await boot()
  const rw = await apply(was, NEW), rn = await apply(now, NEW)
  assert.deepEqual(rn, rw)
  assert.deepEqual(rn, { added: 2, left: 2 })
  assert.deepEqual(await dump(now), await dump(was))
  assert.deepEqual((await dump(now)).filter(x => x.left).map(x => x.member), ['H~B1', 'H~OLD'])
})

test('實跑：p_skip_leave=false 或 null → 與不帶相同（離開照常）', { skip }, async () => {
  const was = await boot(false)
  const rw = await apply(was, NEW)
  for (const v of [false, null]) {
    const now = await boot()
    assert.deepEqual(await apply(now, NEW, v), rw)
    assert.deepEqual(await dump(now), await dump(was))
  }
})

test('實跑：舊 Edge 的兩參數具名呼叫在新函式上照常（部署空檔）；新舊簽名不並存', { skip }, async () => {
  const db = await boot()
  assert.equal((await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_room_auto_apply'`)).rows[0].n, 1)
  const r = (await db.query(`select public.asn_relay_room_auto_apply(p_node => 'H', p_joins => $1::jsonb) r`, [JSON.stringify(NEW)])).rows[0].r
  assert.deepEqual(r, { added: 2, left: 2 })
})

test('實跑：p_skip_leave=true 時手動加入的成員、別的節點、已離開的成員重新出現的規則照舊', { skip }, async () => {
  const db = await boot()
  await db.exec(`update relay.room_members set left_at = now() where member = 'H~OLD'`)
  const r = await apply(db, [{ room: 'g', name: 'N1' }, { room: 'x', name: 'A1' }, { room: 'g', name: 'ZZ' }], true) // 沒有的群組、不在 roster 的視窗略過
  assert.deepEqual(r, { added: 1, left: 0 })
  const d = await dump(db)
  assert.equal(d.find(x => x.member === 'H~OLD').left, true, '已離開的不被復活')
  assert.equal(d.find(x => x.member === 'H~B1').left, false)
})

test('實跑：節點不存在回 forbidden、joins 不是陣列回 bad_request，帶不帶 p_skip_leave 都一樣', { skip }, async () => {
  const db = await boot()
  for (const skipLeave of [[], [true]]) {
    assert.deepEqual((await db.query(`select public.asn_relay_room_auto_apply('nope', '[]'::jsonb${skipLeave.length ? ', true' : ''}) r`)).rows[0].r, { error: 'forbidden' })
    assert.deepEqual((await db.query(`select public.asn_relay_room_auto_apply('H', '{}'::jsonb${skipLeave.length ? ', true' : ''}) r`)).rows[0].r, { error: 'bad_request' })
  }
})

test('實跑：回復腳本換回舊行為（兩參數；離開照常；三參數簽名沒了）', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  assert.equal((await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_room_auto_apply'`)).rows[0].n, 1)
  assert.deepEqual(await apply(db, NEW), { added: 2, left: 2 })
  await assert.rejects(() => apply(db, NEW, true))
})

// 正式庫現況：相容函式 irori_relay_room_auto_apply（sql、轉呼叫 asn_ 版）取自改名 migration 原文
const renameSrc = read('../supabase/migrations/20261023040000_asn_relay_rename.sql')
const compatFn = fnOf(renameSrc, 'irori_relay_room_auto_apply')
const callCompat = async db => (await db.query(`select public.irori_relay_room_auto_apply('H', $1::jsonb) r`, [JSON.stringify(NEW)])).rows[0].r
const bootCompat = async apply => {
  const db = await boot(false) // 改之前的 asn_ 兩參數函式
  await db.exec(compatFn)
  if (apply) await db.exec(mig)
  return db
}

test('實跑：相容函式 irori_relay_room_auto_apply 在 drop 舊簽名時不受影響，套用前後、回復後呼叫結果都與改之前相同', { skip }, async () => {
  assert.match(compatFn, /select public\.asn_relay_room_auto_apply\(p_node, p_joins\)/)
  const was = await bootCompat(false)
  const expected = await callCompat(was)
  assert.deepEqual(expected, { added: 2, left: 2 })
  const db = await bootCompat(true) // 套用 migration（drop 舊簽名）不因相依失敗
  const exists = async () => (await db.query(`select count(*)::int n from pg_proc where proname = 'irori_relay_room_auto_apply'`)).rows[0].n
  assert.equal(await exists(), 1, 'migration 沒有把相容函式一起刪掉')
  assert.deepEqual(await callCompat(db), expected)
  assert.deepEqual(await dump(db), await dump(was))
  await db.exec(down) // 回復
  assert.equal(await exists(), 1)
  const db2 = await bootCompat(true)
  await db2.exec(down)
  assert.deepEqual(await callCompat(db2), expected)
})

const privs = async (db, sig) => (await db.query(
  `select r, has_function_privilege(r, $1, 'execute') ok from unnest(array['service_role','anon','authenticated']) r`, [sig])).rows
  .reduce((o, x) => ({ ...o, [x.r]: x.ok }), {})

test('實跑：授權只給 service_role（新函式與回復後的舊函式），且 security definer、search_path 為空', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await privs(db, 'public.asn_relay_room_auto_apply(text, jsonb, boolean)'), { service_role: true, anon: false, authenticated: false })
  const p = (await db.query(`select prosecdef, proconfig from pg_proc where proname = 'asn_relay_room_auto_apply'`)).rows[0]
  assert.equal(p.prosecdef, true)
  assert.deepEqual(p.proconfig, ['search_path=""'])
  await db.exec(down)
  assert.deepEqual(await privs(db, 'public.asn_relay_room_auto_apply(text, jsonb)'), { service_role: true, anon: false, authenticated: false })
  const q = (await db.query(`select prosecdef, proconfig, pronargs from pg_proc where proname = 'asn_relay_room_auto_apply'`)).rows
  assert.deepEqual(q, [{ prosecdef: true, proconfig: ['search_path=""'], pronargs: 2 }])
})
