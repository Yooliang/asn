import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const dir = new URL('../migrations/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const F = '20261221300000_node_caps_30_40.sql'
const mig = read(`../migrations/${F}`)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite（pglite）'

const FNS = [
  ['asn_node_create', '20261119200000_web_sessions.sql'],
  ['asn_cloud_node_create', '20261212120000_node_kind_cloud.sql'],
  ['asn_device_code_approve', '20261216060000_device_key_bind_code.sql'],
  ['asn_cloud_channel_invite', '20261216030000_cloud_channels.sql'],
]

function fnText(sql, name) {
  const i = sql.search(new RegExp(`create or replace function public\\.${name}\\(`, 'i'))
  assert.ok(i >= 0, name)
  const a = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$', a + 10) + '$function$'.length) + ';'
}
const noComment = t => t.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const numbered = t => t.replaceAll('relay.node_cap_total()', '20').replaceAll('relay.node_cap_cloud()', '10')
const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()

test('靜態：四支函式各自只差兩個數字的來源，其餘與目前最新定義逐字相同', () => {
  for (const [name, old] of FNS) {
    assert.equal(numbered(fnText(mig, name)), noComment(fnText(read(`../migrations/${old}`), name)), name)
    assert.ok(/relay\.node_cap_total\(\)/.test(fnText(mig, name)), `${name} 讀總數上限`)
  }
  for (const name of ['asn_cloud_node_create', 'asn_device_code_approve', 'asn_cloud_channel_invite']) {
    assert.ok(/relay\.node_cap_cloud\(\)/.test(fnText(mig, name)), `${name} 讀雲端代理上限`)
  }
})

test('靜態：舊定義確實是新遷移之前最後一次定義它們的檔', () => {
  for (const [name, old] of FNS) {
    const last = files.filter(f => f < F && new RegExp(`create or replace function public\\.${name}\\(`, 'i').test(read(`../migrations/${f}`))).pop()
    assert.equal(last, old, name)
  }
})

test('靜態：新遷移只建兩個小函式與這四支函式，數字只出現在小函式裡', () => {
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]),
    ['relay.node_cap_total', 'relay.node_cap_cloud', ...FNS.map(f => `public.${f[0]}`)])
  assert.match(mig, /node_cap_total\(\) returns integer[\s\S]*?select 40\n/)
  assert.match(mig, /node_cap_cloud\(\) returns integer[\s\S]*?select 30\n/)
  for (const n of ['total', 'cloud']) {
    assert.ok(mig.includes(`revoke all on function relay.node_cap_${n}() from public, anon, authenticated;`))
    assert.ok(mig.includes(`grant execute on function relay.node_cap_${n}() to service_role;`))
  }
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  for (const sql of [mig, down]) assert.doesNotMatch(sql, /--/)
})

test('靜態：回復檔把四支函式換回舊定義、最後拿掉兩個小函式', () => {
  for (const [name, old] of FNS) {
    assert.equal(fnText(down, name), noComment(fnText(read(`../migrations/${old}`), name)), name)
  }
  assert.ok(down.lastIndexOf('create or replace function') < down.indexOf('drop function if exists relay.node_cap_total();'))
  assert.ok(down.includes('drop function if exists relay.node_cap_cloud();'))
  const kept = down.slice(0, down.indexOf('drop function if exists relay.node_cap_total();'))
  assert.doesNotMatch(kept, /node_cap_/)
})

test('靜態：網頁節點的十個上限函式不在這張裡', () => {
  assert.doesNotMatch(mig, /kind = 'web'\)/)
  assert.doesNotMatch(mig, /asn_relay_web_touch/)
})

async function setup() {
  const U = '11111111-1111-1111-1111-111111111111'
  const T = 'aaaaaaaa-0000-0000-0000-000000000001'
  const steps = [`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, id_prefix text, status text default 'active', owner_name text);
    create table relay.nodes(id text primary key, name text, key_hash text not null, bell_topic text not null, kind text, role text default 'member',
      can_invite boolean default false, machine text, status text default 'active', last_seen_at timestamptz, tenant_id uuid, owner_user uuid,
      device_id text, created_via text, name_by_owner boolean default false, created_at timestamptz default now());
    create table relay.account_events(user_id uuid, event text, node text, detail jsonb, at timestamptz default now());
    insert into relay.tenants values ('${T}', '${U}', 't1-', 'active', '良糕');
    create function relay.asn_ensure_tenant(p_user uuid, p_x text) returns relay.tenants language sql as
      $$ select * from relay.tenants where owner_user = p_user $$;
    set check_function_bodies = off;`]
  const pieces = mig.slice(mig.indexOf('create or replace function relay.node_cap_total'), mig.indexOf('create or replace function public.asn_device_code_approve'))
  steps.push(pieces)
  const db = track(await PGlite.after(steps))
  const add = (n, o = {}) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, kind, tenant_id, owner_user, created_via, status) values ($1, 'x', 'h' || $1, 'b' || $1, $2, $3, $4, $5, $6)`,
    [n, o.kind ?? 'other', T, U, o.via ?? null, o.status ?? 'active'])
  const create = async i => (await db.query(`select public.asn_node_create($1, $2, $2, $3, $4, $5) r`, [U, '電腦' + i, 'devid-' + String(i).padStart(16, 'x'), 'k' + i, 'bell' + i])).rows[0].r
  const cloud = async i => (await db.query(`select public.asn_cloud_node_create($1, $2, $3, $4) r`, [U, '雲端' + i, 'ck' + i, 'cbell' + i])).rows[0].r
  return { db, add, create, cloud }
}

test('實跑：兩個小函式回 40 與 30，公開角色不能呼叫', { skip }, async () => {
  const { db } = await setup()
  assert.equal((await db.query(`select relay.node_cap_total() v`)).rows[0].v, 40)
  assert.equal((await db.query(`select relay.node_cap_cloud() v`)).rows[0].v, 30)
  for (const role of ['anon', 'authenticated']) {
    for (const f of ['relay.node_cap_total()', 'relay.node_cap_cloud()']) {
      assert.equal((await db.query(`select has_function_privilege('${role}', '${f}', 'execute') v`)).rows[0].v, false, `${role} ${f}`)
    }
  }
})

test('實跑：雲端代理第 30 個建得起來，第 31 個被擋', { skip }, async () => {
  const { add, cloud } = await setup()
  for (let i = 0; i < 29; i++) await add('c' + i, { kind: 'cloud', via: 'cloud-invite' })
  assert.ok((await cloud(1)).id, '第 30 個')
  assert.deepEqual(await cloud(2), { error: 'too_many' })
})

test('實跑：節點總數第 40 個建得起來，第 41 個被擋；網頁節點不算', { skip }, async () => {
  const { add, create } = await setup()
  for (let i = 0; i < 39; i++) await add('p' + i)
  for (let i = 0; i < 10; i++) await add('w' + i, { kind: 'web' })
  assert.ok((await create(1)).id, '第 40 個')
  assert.deepEqual(await create(2), { error: 'too_many' })
})

test('實跑：電腦加雲端代理合計到 40 就被總數擋，雲端代理沒到 30 也一樣', { skip }, async () => {
  const { add, cloud } = await setup()
  for (let i = 0; i < 20; i++) await add('p' + i)
  for (let i = 0; i < 19; i++) await add('c' + i, { kind: 'cloud', via: 'cloud-invite' })
  assert.ok((await cloud(1)).id, '第 40 個')
  assert.deepEqual(await cloud(2), { error: 'too_many' })
})
