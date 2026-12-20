import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const dir = new URL('../migrations/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const F = '20261221400000_limit_tables.sql'
const BASE = '20261221300000_node_caps_30_40.sql'
const mig = read(`../migrations/${F}`)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const base = read(`../migrations/${BASE}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite（pglite）'

const FNS = ['asn_node_create', 'asn_cloud_node_create', 'asn_device_code_approve', 'asn_cloud_channel_invite']

function fnText(sql, name, schema = 'public') {
  const i = sql.search(new RegExp(`create or replace function ${schema}\\.${name}\\(`, 'i'))
  assert.ok(i >= 0, name)
  const a = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$', a + 10) + '$function$'.length) + ';'
}
const withUser = t => t.replaceAll('relay.node_cap_total()', 'relay.node_cap_total(p_user)').replaceAll('relay.node_cap_cloud()', 'relay.node_cap_cloud(p_user)')
const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()

test('靜態：四支建節點函式與上一版逐字相同，只差把帳號傳進上限函式', () => {
  for (const name of FNS) {
    assert.equal(fnText(mig, name), withUser(fnText(base, name)), name)
    assert.match(fnText(mig, name), /relay\.node_cap_total\(p_user\)/, name)
  }
  for (const name of ['asn_cloud_node_create', 'asn_device_code_approve', 'asn_cloud_channel_invite']) {
    assert.match(fnText(mig, name), /relay\.node_cap_cloud\(p_user\)/, name)
  }
  for (const name of FNS) assert.doesNotMatch(fnText(mig, name), /node_cap_(total|cloud)\(\)/, name)
})

test('靜態：上一版確實是新遷移之前最後一次定義它們的檔', () => {
  for (const name of FNS) {
    const last = files.filter(f => f < F && new RegExp(`create or replace function public\\.${name}\\(`, 'i').test(read(`../migrations/${f}`))).pop()
    assert.equal(last, BASE, name)
  }
})

test('靜態：新遷移建兩張表、兩個帶帳號的小函式、四支函式與設定函式，並拿掉無參數的舊小函式', () => {
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]),
    ['relay.node_cap_total', 'relay.node_cap_cloud', ...FNS.map(f => `public.${f}`), 'public.asn_relay_limit_set'])
  assert.deepEqual([...mig.matchAll(/create table if not exists ([\w.]+)/gi)].map(m => m[1]), ['relay.site_limits', 'relay.account_limits'])
  assert.ok(mig.includes('drop function relay.node_cap_total();'))
  assert.ok(mig.includes('drop function relay.node_cap_cloud();'))
  assert.match(mig, /key in \('node_cap_total', 'node_cap_cloud'\)/)
  assert.match(mig, /value between 1 and 1000/)
  assert.match(mig, /\('node_cap_total', 40\), \('node_cap_cloud', 30\)/)
  assert.match(fnText(mig, 'node_cap_total', 'relay'), /\n    40\)/)
  assert.match(fnText(mig, 'node_cap_cloud', 'relay'), /\n    30\)/)
  for (const t of ['site_limits', 'account_limits']) {
    assert.ok(mig.includes(`alter table relay.${t} enable row level security;`))
    assert.ok(mig.includes(`revoke all on relay.${t} from public, anon, authenticated;`))
  }
  for (const f of ['relay.node_cap_total(uuid)', 'relay.node_cap_cloud(uuid)', 'public.asn_relay_limit_set(text, integer, uuid)']) {
    assert.ok(mig.includes(`revoke all on function ${f} from public, anon, authenticated;`), f)
    assert.ok(mig.includes(`grant execute on function ${f} to service_role;`), f)
  }
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  for (const sql of [mig, down]) assert.doesNotMatch(sql, /--/)
})

test('靜態：回復檔把四支函式與兩個無參數小函式逐字還原，再拿掉新函式與兩張表', () => {
  for (const name of FNS) assert.equal(fnText(down, name), fnText(base, name), name)
  assert.equal(fnText(down, 'node_cap_total', 'relay'), fnText(base, 'node_cap_total', 'relay'))
  assert.equal(fnText(down, 'node_cap_cloud', 'relay'), fnText(base, 'node_cap_cloud', 'relay'))
  const last = down.lastIndexOf('create or replace function')
  for (const d of ['drop function if exists relay.node_cap_total(uuid);', 'drop function if exists relay.node_cap_cloud(uuid);',
    'drop function if exists public.asn_relay_limit_set(text, integer, uuid);', 'drop table if exists relay.account_limits;', 'drop table if exists relay.site_limits;']) {
    assert.ok(down.indexOf(d) > last, d)
  }
})

test('靜態：網頁節點的十個上限函式不在這張裡', () => {
  assert.doesNotMatch(mig, /kind = 'web'\)/)
  assert.doesNotMatch(mig, /asn_relay_web_touch/)
})

const U = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, id_prefix text, status text default 'active', owner_name text);
    create table relay.nodes(id text primary key, name text, key_hash text not null, bell_topic text not null, kind text, role text default 'member',
      can_invite boolean default false, machine text, status text default 'active', last_seen_at timestamptz, tenant_id uuid, owner_user uuid,
      device_id text, created_via text, name_by_owner boolean default false, created_at timestamptz default now());
    create table relay.account_events(user_id uuid, event text, node text, detail jsonb, at timestamptz default now());
    insert into relay.tenants values ('${T}', '${U}', 't1-', 'active', '良糕'), ('${T2}', '${U2}', 't2-', 'active', '二號');
    create function relay.asn_ensure_tenant(p_user uuid, p_x text) returns relay.tenants language sql as
      $$ select * from relay.tenants where owner_user = p_user $$;
    set check_function_bodies = off;`)
  const tables = mig.slice(mig.indexOf('create table if not exists relay.site_limits'), mig.indexOf('create or replace function public.asn_device_code_approve'))
  const setter = mig.slice(mig.indexOf('create or replace function public.asn_relay_limit_set'), mig.lastIndexOf('commit;'))
  await db.exec(tables)
  await db.exec(setter)
  const add = (n, o = {}) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, kind, tenant_id, owner_user, created_via, status) values ($1, 'x', 'h' || $1, 'b' || $1, $2, $3, $4, $5, $6)`,
    [n, o.kind ?? 'other', o.owner === U2 ? T2 : T, o.owner ?? U, o.via ?? null, o.status ?? 'active'])
  const create = async (i, user = U) => (await db.query(`select public.asn_node_create($1, $2, $2, $3, $4, $5) r`, [user, '電腦' + i, 'devid-' + String(i).padStart(16, 'x'), 'k' + user.slice(0, 2) + i, 'bell' + user.slice(0, 2) + i])).rows[0].r
  const cloud = async (i, user = U) => (await db.query(`select public.asn_cloud_node_create($1, $2, $3, $4) r`, [user, '雲端' + i, 'ck' + user.slice(0, 2) + i, 'cbell' + user.slice(0, 2) + i])).rows[0].r
  const set = async (key, value, user = null) => (await db.query(`select public.asn_relay_limit_set($1, $2, $3) r`, [key, value, user])).rows[0].r
  const cap = async (name, user = U) => (await db.query(`select relay.${name}($1) v`, [user])).rows[0].v
  return { db, add, create, cloud, set, cap }
}

test('實跑：沒動過就是 40 與 30，兩張表有預設列', { skip }, async () => {
  const { db, cap } = await setup()
  assert.equal(await cap('node_cap_total'), 40)
  assert.equal(await cap('node_cap_cloud'), 30)
  assert.deepEqual((await db.query(`select key, value from relay.site_limits order by key`)).rows, [{ key: 'node_cap_cloud', value: 30 }, { key: 'node_cap_total', value: 40 }])
})

test('實跑：改全站預設後生效，上限變 5 時第 6 個節點被擋', { skip }, async () => {
  const { add, create, set, cap } = await setup()
  assert.deepEqual(await set('node_cap_total', 5), { ok: true })
  assert.equal(await cap('node_cap_total'), 5)
  for (let i = 0; i < 4; i++) await add('p' + i)
  assert.ok((await create(1)).id, '第 5 個')
  assert.deepEqual(await create(2), { error: 'too_many' })
})

test('實跑：雲端代理的全站預設也能改', { skip }, async () => {
  const { add, cloud, set } = await setup()
  await set('node_cap_cloud', 2)
  await add('c0', { kind: 'cloud', via: 'cloud-invite' })
  assert.ok((await cloud(1)).id, '第 2 個')
  assert.deepEqual(await cloud(2), { error: 'too_many' })
})

test('實跑：單一帳號覆寫只影響那個帳號', { skip }, async () => {
  const { add, create, set, cap } = await setup()
  assert.deepEqual(await set('node_cap_total', 2, U2), { ok: true })
  assert.equal(await cap('node_cap_total', U2), 2)
  assert.equal(await cap('node_cap_total', U), 40)
  await add('q0', { owner: U2 })
  await add('q1', { owner: U2 })
  assert.deepEqual(await create(1, U2), { error: 'too_many' })
  assert.ok((await create(1, U)).id, '另一個帳號照常')
})

test('實跑：單一帳號的覆寫可以比全站預設大', { skip }, async () => {
  const { add, create, set } = await setup()
  await set('node_cap_total', 2)
  await set('node_cap_total', 3, U)
  await add('p0'); await add('p1')
  assert.ok((await create(1)).id, '第 3 個')
  assert.deepEqual(await create(2), { error: 'too_many' })
})

test('實跑：值給空就刪掉帳號覆寫，回到全站預設', { skip }, async () => {
  const { db, set, cap } = await setup()
  await set('node_cap_total', 2, U2)
  assert.deepEqual(await set('node_cap_total', null, U2), { ok: true })
  assert.equal(await cap('node_cap_total', U2), 40)
  assert.equal((await db.query(`select count(*)::int n from relay.account_limits`)).rows[0].n, 0)
})

test('實跑：兩張表被清空時走後備值，不會變成不限', { skip }, async () => {
  const { db, set, cap } = await setup()
  await set('node_cap_total', 2, U)
  await db.exec(`delete from relay.account_limits; delete from relay.site_limits;`)
  assert.equal(await cap('node_cap_total'), 40)
  assert.equal(await cap('node_cap_cloud'), 30)
})

test('實跑：不合法的 key、範圍外的值、全站預設給空都被擋，表不變', { skip }, async () => {
  const { db, set } = await setup()
  const before = (await db.query(`select key, value from relay.site_limits order by key`)).rows
  for (const args of [['bad_key', 5], [null, 5], ['node_cap_total', 0], ['node_cap_total', 1001], ['node_cap_total', -3], ['node_cap_total', null], ['node_cap_total', 0, U], ['node_cap_cloud', 1001, U]]) {
    assert.deepEqual(await set(...args), { error: 'bad_request' }, JSON.stringify(args))
  }
  assert.deepEqual((await db.query(`select key, value from relay.site_limits order by key`)).rows, before)
  assert.equal((await db.query(`select count(*)::int n from relay.account_limits`)).rows[0].n, 0)
  await assert.rejects(db.query(`insert into relay.site_limits values ('other', 5)`))
  await assert.rejects(db.query(`insert into relay.account_limits values ('${U}', 'node_cap_total', 2000)`))
})

test('實跑：每次設定都在 account_events 留一筆，只記鍵、值與範圍', { skip }, async () => {
  const { db, set } = await setup()
  await set('node_cap_total', 7)
  await set('node_cap_cloud', 9, U2)
  await set('node_cap_cloud', null, U2)
  const rows = (await db.query(`select user_id, event, node, detail from relay.account_events order by at, detail::text`)).rows
  assert.equal(rows.length, 3)
  assert.ok(rows.every(r => r.event === 'limit_set' && r.node === null))
  assert.ok(rows.some(r => r.user_id === null && r.detail.scope === 'site' && r.detail.key === 'node_cap_total' && r.detail.value === 7))
  assert.ok(rows.some(r => r.user_id === U2 && r.detail.scope === 'account' && r.detail.key === 'node_cap_cloud' && r.detail.value === 9))
  assert.ok(rows.some(r => r.user_id === U2 && r.detail.value === null))
  assert.ok(rows.every(r => Object.keys(r.detail).sort().join() === 'key,scope,value'))
})

test('實跑：匿名與登入角色不能讀寫兩張表，也不能呼叫三個函式；後台角色可以', { skip }, async () => {
  const { db } = await setup()
  for (const role of ['anon', 'authenticated']) {
    for (const t of ['relay.site_limits', 'relay.account_limits']) {
      for (const p of ['select', 'insert', 'update', 'delete']) {
        assert.equal((await db.query(`select has_table_privilege('${role}', '${t}', '${p}') v`)).rows[0].v, false, `${role} ${t} ${p}`)
      }
    }
    for (const f of ['relay.node_cap_total(uuid)', 'relay.node_cap_cloud(uuid)', 'public.asn_relay_limit_set(text, integer, uuid)']) {
      assert.equal((await db.query(`select has_function_privilege('${role}', '${f}', 'execute') v`)).rows[0].v, false, `${role} ${f}`)
    }
  }
  for (const f of ['relay.node_cap_total(uuid)', 'relay.node_cap_cloud(uuid)', 'public.asn_relay_limit_set(text, integer, uuid)']) {
    assert.equal((await db.query(`select has_function_privilege('service_role', '${f}', 'execute') v`)).rows[0].v, true, f)
  }
})
