import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224380000_web_ended_nodes.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const H = n => String(n).repeat(64)
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function boot(include = f => f <= F) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(include)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const touch = (s, u = U1) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true)`, [u, S(s), H(s % 10)])
  const nodeOf = async s => (await db.query('select node_id from relay.web_sessions where session_id = $1', [S(s)])).rows[0].node_id
  const back = (s, column, ago) => db.query(`update relay.web_sessions set ${column} = now() - $2::interval where session_id = $1`, [S(s), ago])
  return { db, one, touch, nodeOf, idle: (s, ago) => back(s, 'last_seen_at', ago), age: (s, ago) => back(s, 'first_seen_at', ago), signedOut: (s, ago) => back(s, 'signed_out_at', ago) }
}
const ended = (...nodes) => ({ tenant: T1, nodes })

test('#6843 靜態：在交易內、只給後台；回復檔把兩支函式逐字換回上一版並拿掉新函式', () => {
  for (const sql of [mig, down]) assert.match(sql, /^begin;\n[\s\S]*\ncommit;\n$/)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/i)
  const pick = (sql, name) => sql.slice(sql.indexOf(`create or replace function ${name}(`), sql.indexOf('$function$;', sql.indexOf(`create or replace function ${name}(`)))
  for (const [name, prev] of [['public.asn_relay_web_touch', '20261221545000_web_idle_choice.sql'], ['relay.web_end_sessions', '20261217300000_web_session_life.sql']]) {
    assert.ok(pick(down, name).length > 200, name)
    assert.equal(pick(down, name), pick(readMigration(prev), name), name)
  }
  for (const gone of ['function if exists relay.web_ended(uuid, jsonb)', 'function if exists relay.web_ends_at(timestamptz)', 'trigger if exists tenants_link_off on relay.tenants', 'function if exists relay.link_off_stamp()']) assert.ok(down.includes(`drop ${gone};`), gone)
})

test('#6843 實跑：閒置過久或滿 14 天的登入來請求，回已登出並交出那個網頁節點；沒到期的不帶清單', { skip }, async () => {
  const b = await boot()
  for (const s of [1, 2, 3]) assert.equal('ended' in await b.touch(s), false)
  await b.idle(1, '5 hours'); await b.age(2, '15 days')
  assert.deepEqual(await b.touch(1), { error: 'signed_out', ended: ended(await b.nodeOf(1)) })
  assert.deepEqual(await b.touch(2), { error: 'signed_out', ended: ended(await b.nodeOf(2)) })
  const ok = await b.touch(3)
  assert.deepEqual([ok.error, 'ended' in ok, ok.node.id], [undefined, false, await b.nodeOf(3)])
})

test('#6843 實跑：同帳號有新登入時，順手收掉的（閒置、滿期限、同瀏覽器的舊登入）全部交出來，不含別人的與還有效的', { skip }, async () => {
  const b = await boot()
  for (const s of [1, 2, 3, 4]) await b.touch(s)
  await b.touch(5, U2)
  await b.idle(1, '5 hours'); await b.age(2, '15 days'); await b.idle(5, '5 hours')
  const r = await b.touch(13)
  assert.equal(r.created, true)
  assert.deepEqual(r.ended, ended(await b.nodeOf(1), await b.nodeOf(2), await b.nodeOf(3)))
  assert.equal((await b.touch(4)).error, undefined)
})

test('#6843 實跑：收掉到期的之後名額仍然滿，錯誤照舊、清單照交', { skip }, async () => {
  const b = await boot()
  await b.touch(1)
  await b.db.exec(`insert into relay.nodes (id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
    select 'w' || i, '瀏覽器', 'web:' || i, 'bell' || i, 'web', 'member', '瀏覽器', 'active', '${T1}', '${U1}', 'web', 'web-login' from generate_series(1, 10) i;`)
  await b.idle(1, '5 hours')
  assert.deepEqual(await b.touch(2), { error: 'too_many', ended: ended(await b.nodeOf(1)) })
})

test('#6843 實跑：每天的清理收掉的，那個網頁下次來請求時交出來；超過連線壽命（30 分鐘）後不再交', { skip }, async () => {
  const b = await boot()
  await b.touch(1); await b.touch(2)
  await b.age(1, '15 days')
  await b.one('public.asn_relay_web_sessions_purge()')
  const gone = { error: 'signed_out', ended: ended(await b.nodeOf(1)) }
  assert.deepEqual([await b.touch(1), await b.touch(1)], [gone, gone])
  assert.equal((await b.touch(2)).error, undefined)
  await b.signedOut(1, '32 minutes')
  assert.deepEqual(await b.touch(1), gone)
  await b.signedOut(1, '36 minutes')
  assert.deepEqual(await b.touch(1), { error: 'signed_out' })
})

test('#6843 實跑：憑證對的瀏覽器代號不符時不交節點；單一登出的回傳只多 nodes', { skip }, async () => {
  const b = await boot()
  await b.touch(1)
  const node = await b.nodeOf(1)
  assert.deepEqual(await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, node]).then(({ bell_topics, ...r }) => [bell_topics.length, r]), [1, { count: 1, nodes: [node] }])
  assert.deepEqual(await b.one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true)`, [U1, S(1), H(9)]), { error: 'forbidden' })
})

test('#6843 實跑：每次來請求都交出登入的硬性期限（第一次登入起 14 天），不因一直有在用而往後', { skip }, async () => {
  const b = await boot()
  const due = async () => Number((await b.db.query(`select floor(extract(epoch from first_seen_at + interval '14 days')) d from relay.web_sessions where session_id = $1`, [S(1)])).rows[0].d)
  assert.equal((await b.touch(1)).node.ends_at, await due())
  await b.age(1, '13 days 23 hours 50 minutes')
  await b.idle(1, '40 seconds')
  const { ends_at } = (await b.touch(1)).node
  assert.equal(ends_at, await due())
  const left = ends_at - Date.now() / 1000
  assert.ok(left > 580 && left <= 601, String(left))
})

test('#6843 實跑：閒置檔位最短的一檔也比連線最長壽命（含憑證效期、時鐘差與 30 秒內不更新）長，所以閒置不會早於連線到期', { skip }, async () => {
  const b = await boot()
  const worker = fs.readFileSync(new URL('../../cloudflare/relay-proxy/worker.js', import.meta.url), 'utf8')
  const [conn, ttl, skew] = ['LINK_CONN_SECONDS', 'LINK_TOKEN_MAX_TTL', 'LINK_IAT_SKEW'].map((name) => Number(worker.match(new RegExp(`const ${name} = (\\d+)`))[1]))
  const shortest = await b.one('(select min(m) from unnest(relay.web_idle_options()) m)')
  assert.ok(shortest * 60 > conn + ttl + skew + 30, `${shortest * 60} ${conn} ${ttl} ${skew}`)
})

test('#6843 實跑：帳號的常駐層旗標拿掉後 35 分鐘內，網頁來請求時交出整個帳號的網頁節點（每筆登入最多 30 秒一次）；別的帳號、重新打開、改別的設定都不交', { skip }, async () => {
  const b = await boot()
  const features = (value, tenant = T1) => b.db.query('update relay.tenants set features = $1::jsonb where id = $2', [JSON.stringify(value), tenant])
  const come = async (s, u) => { await b.idle(s, '40 seconds'); return b.touch(s, u) }
  const offAt = (ago) => b.db.query('update relay.tenants set link_off_at = now() - $1::interval where id = $2', [ago, T1])
  await b.touch(1); await b.touch(2); await b.touch(5, U2)
  const all = ended(...[await b.nodeOf(1), await b.nodeOf(2)].sort())
  await features({ web_idle_minutes: 240 })
  assert.equal('ended' in await come(1), false)
  await features({ link_push: true }); await features({ link_push: true, web_idle_minutes: 240 })
  assert.equal('ended' in await come(1), false)
  for (const off of [{ web_idle_minutes: 240 }, { link_push: false }, { link_push: 'true' }]) {
    await features({ link_push: true }); await features(off)
    const r = await come(1)
    assert.deepEqual([r.error, r.node.id, r.ended], [undefined, await b.nodeOf(1), all], JSON.stringify(off))
    assert.equal('ended' in await b.touch(1), false)
    assert.deepEqual((await come(2)).ended, all)
    assert.equal('ended' in await come(5, U2), false)
  }
  await features({ web_idle_minutes: 60 })
  assert.deepEqual((await come(1)).ended, all)
  await offAt('36 minutes')
  assert.equal('ended' in await come(1), false)
  await offAt('1 minute'); await features({ link_push: true })
  assert.equal('ended' in await come(1), false)
  await offAt('0 minutes')
  assert.deepEqual((await come(1)).ended, all)
})

test('#6843 實跑：回復檔套回去就跟以前一樣，不帶清單', { skip }, async () => {
  const b = await boot()
  await b.db.exec(runnable(down))
  await b.touch(1)
  await b.idle(1, '5 hours')
  assert.deepEqual(await b.touch(1), { error: 'signed_out' })
  assert.equal(await b.one(`to_regprocedure('relay.web_ended(uuid, jsonb)')`), null)
  await b.db.exec(`update relay.tenants set features = '{"link_push": true}'; update relay.tenants set features = '{}';`)
})
