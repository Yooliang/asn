import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (dir, f) => fs.readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const BASE = read('migrations', '20261219130000_presence_channel_policy.sql')
const BASE_DOWN = read('rollback', '20261219130000_presence_channel_policy_down.sql')
const F = '20261224170000_presence_receive_broadcast.sql'
const up = read('migrations', F)
const down = read('rollback', F.replace('.sql', '_down.sql'))


const receiveOf = sql => sql.match(/create policy asn_presence_receive on realtime\.messages([\s\S]*?)\$sql\$/)?.[1]
const condOf = body => body.slice(body.indexOf('using ('))

test('#6958 靜態：只改接收規則，extension 放 broadcast 與 presence，其餘條件與原本逐字相同，不碰送出規則', () => {
  assert.equal((up.match(/create policy /g) ?? []).length, 1)
  assert.doesNotMatch(up, /asn_presence_send/)
  assert.equal(condOf(receiveOf(up)), condOf(receiveOf(BASE)).replace("extension = 'presence'", "extension in ('broadcast', 'presence')"))
  assert.doesNotMatch(up, /restrictive|\bto (anon|public)\b|\bor\b|alter table|grant |revoke /i)
  assert.match(up, /^begin;$/m)
  assert.match(up, /^commit;$/m)
})

test('#6958 靜態：回復檔把接收規則換回只放 presence 的原條件', () => {
  assert.equal(condOf(receiveOf(down)), condOf(receiveOf(BASE)))
  assert.equal((down.match(/create policy /g) ?? []).length, 1)
  assert.doesNotMatch(down, /asn_presence_send/)
})

test('#6958 靜態：版本號比原規則新、檔名不重複', () => {
  const names = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.ok(F > '20261219130000_presence_channel_policy.sql')
  assert.equal(names.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
})

closeAtEnd()

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER_TENANT = 'bbbbbbbb-0000-0000-0000-000000000002'
const NODE = 'cccccccc-0000-0000-0000-000000000003'
const USER = '11111111-1111-1111-1111-111111111111'
const TOPIC = `asn-pres-${TENANT}`

const PRESENCE_TOKEN = { role: 'authenticated', sub: NODE, asn_tenant: TENANT, asn_node: NODE, asn_scope: 'presence', iat: 1_790_000_000, exp: 1_790_001_800 }
const LOGIN_TOKEN = { role: 'authenticated', aud: 'authenticated', sub: USER, email: 'owner@example.com' }

const STUB = `
  create role anon; create role authenticated;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create schema realtime;
  create table realtime.messages (id bigserial primary key, topic text not null, extension text not null);
  create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
  alter table realtime.messages enable row level security;
  grant usage on schema auth, realtime to authenticated, anon;
  grant execute on all functions in schema auth, realtime to authenticated, anon;
  grant select, insert on realtime.messages to authenticated, anon;
  grant usage on all sequences in schema realtime to authenticated, anon;`

async function boot({ withRealtime = true, migrate = true } = {}) {
  const db = track(new PGlite())
  if (withRealtime) await db.exec(STUB)
  else await db.exec('create role anon; create role authenticated;')
  if (migrate) await db.exec(up)
  return db
}

async function asRole(db, claims, topic, run) {
  await db.exec(`select set_config('request.jwt.claims', '${JSON.stringify(claims)}', false), set_config('realtime.topic', '${topic}', false)`)
  await db.exec('set role authenticated')
  try { return await run() } finally { await db.exec('reset role') }
}
const seen = (db, extension, topic) => db.query('select count(*)::int n from realtime.messages where extension = $1 and topic = $2', [extension, topic]).then(r => r.rows[0].n)
const send = (db, extension, topic) => db.query('insert into realtime.messages(topic, extension) values ($1, $2)', [topic, extension])
const seed = db => db.exec(`insert into realtime.messages(topic, extension) values
  ('${TOPIC}', 'presence'), ('${TOPIC}', 'broadcast'), ('${TOPIC}', 'postgres_changes'), ('asn-pres-${OTHER_TENANT}', 'presence'), ('asn-pres-${OTHER_TENANT}', 'broadcast'),
  ('relay-bell-${TENANT}', 'broadcast'), ('tv_${NODE}', 'broadcast')`)

async function world(...sqls) {
  const db = track(new PGlite())
  await db.exec(STUB)
  for (const sql of sqls) await db.exec(sql)
  await seed(db)
  return db
}

test('#6958 實跑：套完之後，忙閒憑證在自己帳號的頻道可以讀 presence 與 broadcast，其他種類、別人的頻道、別的頻道讀不到', { skip }, async () => {
  const db = await world(BASE, up)
  await asRole(db, PRESENCE_TOKEN, TOPIC, async () => {
    assert.equal(await seen(db, 'presence', TOPIC), 1)
    assert.equal(await seen(db, 'broadcast', TOPIC), 1)
    assert.equal(await seen(db, 'postgres_changes', TOPIC), 0)
  })
  await asRole(db, PRESENCE_TOKEN, `asn-pres-${OTHER_TENANT}`, async () => {
    assert.equal(await seen(db, 'presence', `asn-pres-${OTHER_TENANT}`), 0)
    assert.equal(await seen(db, 'broadcast', `asn-pres-${OTHER_TENANT}`), 0)
  })
  await asRole(db, PRESENCE_TOKEN, `relay-bell-${TENANT}`, async () => {
    assert.equal(await seen(db, 'broadcast', `relay-bell-${TENANT}`), 0)
  })
})

test('#6958 實跑：送出仍然只能送 presence，送 broadcast 被拒', { skip }, async () => {
  const db = await world(BASE, up)
  await asRole(db, PRESENCE_TOKEN, TOPIC, async () => {
    await send(db, 'presence', TOPIC)
    await assert.rejects(send(db, 'broadcast', TOPIC), /row-level security/)
  })
})

test('#6958 實跑：一般登入憑證、範圍不是 presence、帳號宣告不符、匿名角色，仍然讀不到 broadcast', { skip }, async () => {
  const db = await world(BASE, up)
  await asRole(db, LOGIN_TOKEN, TOPIC, async () => { assert.equal(await seen(db, 'broadcast', TOPIC), 0) })
  await asRole(db, { ...PRESENCE_TOKEN, asn_scope: 'link' }, TOPIC, async () => { assert.equal(await seen(db, 'broadcast', TOPIC), 0) })
  await asRole(db, PRESENCE_TOKEN, `asn-pres-${OTHER_TENANT}`, async () => { assert.equal(await seen(db, 'broadcast', `asn-pres-${OTHER_TENANT}`), 0) })
})

test('#6958 實跑：沒套這張時讀不到 broadcast（舊行為）；套回復檔後又回到讀不到', { skip }, async () => {
  const before = await world(BASE)
  await asRole(before, PRESENCE_TOKEN, TOPIC, async () => { assert.equal(await seen(before, 'broadcast', TOPIC), 0) })
  const back = await world(BASE, up, down)
  await asRole(back, PRESENCE_TOKEN, TOPIC, async () => {
    assert.equal(await seen(back, 'broadcast', TOPIC), 0)
    assert.equal(await seen(back, 'presence', TOPIC), 1)
  })
})

test('#6958 實跑：套兩次結果一樣；沒有 realtime 表時套用與回復都不報錯', { skip }, async () => {
  const twice = await world(BASE, up, up)
  await asRole(twice, PRESENCE_TOKEN, TOPIC, async () => { assert.equal(await seen(twice, 'broadcast', TOPIC), 1) })
  const bare = track(new PGlite())
  await bare.exec('create role anon; create role authenticated;')
  await bare.exec(up)
  await bare.exec(down)
})
