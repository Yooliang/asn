import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (dir, f) => fs.readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const UP = '20261219130000_presence_channel_policy.sql'
const DOWN = '20261219130000_presence_channel_policy_down.sql'
const up = read('migrations', UP)
const down = read('rollback', DOWN)

const policyBody = (sql, name) => {
  const m = sql.match(new RegExp(`create policy ${name} on realtime\\.messages([\\s\\S]*?)\\$sql\\$`))
  assert.ok(m, `找不到規則 ${name}`)
  return m[1]
}
const RECEIVE = policyBody(up, 'asn_presence_receive')
const SEND = policyBody(up, 'asn_presence_send')

test('靜態：兩條規則都在，一條管接收（select）、一條管送出（insert）', () => {
  assert.match(RECEIVE, /for select to authenticated/)
  assert.match(RECEIVE, /\busing \(/)
  assert.match(SEND, /for insert to authenticated/)
  assert.match(SEND, /\bwith check \(/)
  assert.equal((up.match(/create policy /g) ?? []).length, 2)
})

test('靜態：只放行不拒絕，沒有 restrictive，也沒有動表本身的安全開關', () => {
  assert.equal((up.match(/as permissive/g) ?? []).length, 2)
  assert.doesNotMatch(up, /restrictive/i)
  assert.doesNotMatch(up, /alter table|enable row level security|disable row level security|force row level security/i)
  assert.doesNotMatch(up, /alter policy|drop table|delete from|truncate|grant |revoke /i)
})

test('靜態：兩條規則的條件一模一樣：presence、憑證範圍、帳號宣告非空、頻道名等於前綴加帳號', () => {
  const cond = s => s.slice(s.indexOf('(', s.search(/using|with check/)))
  assert.equal(cond(RECEIVE), cond(SEND))
  for (const body of [RECEIVE, SEND]) {
    assert.match(body, /extension = 'presence'/)
    assert.match(body, /\(select auth\.jwt\(\) ->> 'asn_scope'\) = 'presence'/)
    assert.match(body, /coalesce\(\(select auth\.jwt\(\) ->> 'asn_tenant'\), ''\) <> ''/)
    assert.match(body, /\(select realtime\.topic\(\)\) = 'asn-pres-' \|\| \(select auth\.jwt\(\) ->> 'asn_tenant'\)/)
  }
})

test('靜態：不對 anon、public 放行，條件不是恆真，也不靠角色而不看憑證宣告', () => {
  assert.doesNotMatch(up, /\bto (anon|public)\b/i)
  assert.doesNotMatch(up, /\b(using|with check) \(\s*true\s*\)/i)
  assert.doesNotMatch(up, /\bor\b/i)
  assert.equal((up.match(/to authenticated/g) ?? []).length, 2)
})

test('靜態：在交易內；沒有 realtime 表時整段跳過；先刪同名規則再建，可重跑', () => {
  assert.match(up, /^begin;$/m)
  assert.match(up, /^commit;$/m)
  assert.match(up, /if to_regclass\('realtime\.messages'\) is null then\s+return;/)
  assert.ok(up.indexOf('drop policy if exists asn_presence_receive') < up.indexOf('create policy asn_presence_receive'))
  assert.ok(up.indexOf('drop policy if exists asn_presence_send') < up.indexOf('create policy asn_presence_send'))
})

test('靜態：回復檔只刪這兩條規則，什麼都不建、不動別的', () => {
  const stmts = [...down.matchAll(/\$sql\$([\s\S]*?)\$sql\$/g)].map(m => m[1].trim())
  assert.deepEqual(stmts, [
    'drop policy if exists asn_presence_receive on realtime.messages',
    'drop policy if exists asn_presence_send on realtime.messages',
  ])
  assert.doesNotMatch(down, /create |alter |delete |truncate |grant |revoke |drop (table|function|schema)/i)
  assert.match(down, /^begin;$/m)
  assert.match(down, /^commit;$/m)
})

test('靜態：這支 migration 的版本號是目前最新、檔名不重複', () => {
  const names = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(names.at(-1) >= UP, true)
  assert.equal(names.filter(f => f.startsWith('20261219130000')).length, 1)
})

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
  ('${TOPIC}', 'presence'), ('${TOPIC}', 'broadcast'), ('asn-pres-${OTHER_TENANT}', 'presence'),
  ('relay-bell-${TENANT}', 'broadcast'), ('tv_${NODE}', 'broadcast')`)

test('實跑：帶正確帳號與範圍、頻道名吻合的憑證，可以接收也可以送出', { skip }, async () => {
  const db = await boot(); await seed(db)
  await asRole(db, PRESENCE_TOKEN, TOPIC, async () => {
    assert.equal(await seen(db, 'presence', TOPIC), 1)
    await send(db, 'presence', TOPIC)
  })
})

test('實跑：一般登入憑證（沒有帳號與範圍宣告）接收是空的、送出被拒', { skip }, async () => {
  const db = await boot(); await seed(db)
  await asRole(db, LOGIN_TOKEN, TOPIC, async () => {
    assert.equal(await seen(db, 'presence', TOPIC), 0)
    await assert.rejects(send(db, 'presence', TOPIC), /row-level security/)
  })
})

test('實跑：頻道名裡的帳號和憑證宣告不同，接收與送出都被拒', { skip }, async () => {
  const db = await boot(); await seed(db)
  const other = `asn-pres-${OTHER_TENANT}`
  await asRole(db, PRESENCE_TOKEN, other, async () => {
    assert.equal(await seen(db, 'presence', other), 0)
    await assert.rejects(send(db, 'presence', other), /row-level security/)
  })
})

test('實跑：extension 不是 presence，接收與送出都被拒', { skip }, async () => {
  const db = await boot(); await seed(db)
  await asRole(db, PRESENCE_TOKEN, TOPIC, async () => {
    assert.equal(await seen(db, 'broadcast', TOPIC), 0)
    await assert.rejects(send(db, 'broadcast', TOPIC), /row-level security/)
  })
})

test('實跑：憑證範圍不是 presence，接收與送出都被拒', { skip }, async () => {
  const db = await boot(); await seed(db)
  await asRole(db, { ...PRESENCE_TOKEN, asn_scope: 'other' }, TOPIC, async () => {
    assert.equal(await seen(db, 'presence', TOPIC), 0)
    await assert.rejects(send(db, 'presence', TOPIC), /row-level security/)
  })
})

test('實跑：帳號宣告是空字串或缺少，頻道名只有前綴也不放行', { skip }, async () => {
  const db = await boot(); await seed(db)
  await db.exec(`insert into realtime.messages(topic, extension) values ('asn-pres-', 'presence')`)
  for (const claims of [{ ...PRESENCE_TOKEN, asn_tenant: '' }, { ...PRESENCE_TOKEN, asn_tenant: undefined }]) {
    await asRole(db, claims, 'asn-pres-', async () => {
      assert.equal(await seen(db, 'presence', 'asn-pres-'), 0)
      await assert.rejects(send(db, 'presence', 'asn-pres-'), /row-level security/)
    })
  }
})

test('實跑：匿名角色即使帶同樣的宣告也不放行', { skip }, async () => {
  const db = await boot(); await seed(db)
  await db.exec(`select set_config('request.jwt.claims', '${JSON.stringify({ ...PRESENCE_TOKEN, role: 'anon' })}', false), set_config('realtime.topic', '${TOPIC}', false)`)
  await db.exec('set role anon')
  try {
    assert.equal(await seen(db, 'presence', TOPIC), 0)
    await assert.rejects(send(db, 'presence', TOPIC), /row-level security/)
  } finally { await db.exec('reset role') }
})

test('實跑：只有接收規則、沒有送出規則時，送出被拒（兩條缺一不可）', { skip }, async () => {
  const db = await boot(); await seed(db)
  await db.exec('drop policy asn_presence_send on realtime.messages')
  await asRole(db, PRESENCE_TOKEN, TOPIC, async () => {
    assert.equal(await seen(db, 'presence', TOPIC), 1)
    await assert.rejects(send(db, 'presence', TOPIC), /row-level security/)
  })
})

test('實跑：既有頻道（門鈴、看畫面）的別條規則照舊，新規則不替它們放行也不拿掉它們', { skip }, async () => {
  const db = await boot({ migrate: false }); await seed(db)
  await db.exec(`create policy legacy_broadcast on realtime.messages as permissive for select to authenticated using (extension = 'broadcast')`)
  await db.exec(up)
  for (const topic of [`relay-bell-${TENANT}`, `tv_${NODE}`]) {
    await asRole(db, PRESENCE_TOKEN, topic, async () => {
      assert.equal(await seen(db, 'broadcast', topic), 1)
      assert.equal(await seen(db, 'presence', topic), 0)
      await assert.rejects(send(db, 'presence', topic), /row-level security/)
    })
  }
  const policies = (await db.query(`select policyname from pg_policies where tablename = 'messages' order by 1`)).rows.map(r => r.policyname)
  assert.deepEqual(policies, ['asn_presence_receive', 'asn_presence_send', 'legacy_broadcast'])
})

test('實跑：套兩次結果一樣；回復檔套完只剩別人的規則', { skip }, async () => {
  const db = await boot({ migrate: false }); await seed(db)
  await db.exec(`create policy legacy_broadcast on realtime.messages as permissive for select to authenticated using (extension = 'broadcast')`)
  await db.exec(up); await db.exec(up)
  const names = async () => (await db.query(`select policyname from pg_policies where tablename = 'messages' order by 1`)).rows.map(r => r.policyname)
  assert.deepEqual(await names(), ['asn_presence_receive', 'asn_presence_send', 'legacy_broadcast'])
  await db.exec(down)
  assert.deepEqual(await names(), ['legacy_broadcast'])
  await db.exec(down)
  assert.deepEqual(await names(), ['legacy_broadcast'])
})

test('實跑：沒有 realtime 表的資料庫套用和回復都不報錯、什麼都沒建', { skip }, async () => {
  const db = await boot({ withRealtime: false })
  await db.exec(down)
  assert.equal((await db.query(`select count(*)::int n from pg_policies`)).rows[0].n, 0)
})

closeAtEnd()
