import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221540000_room_bells_web.sql'
const PREV = '20261119200000_web_sessions.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const squash = s => s.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim()
const bellsBody = sql => {
  const low = sql.toLowerCase()
  const s = low.indexOf('create or replace function relay.room_bells(')
  assert.ok(s >= 0)
  return squash(sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 10) + 11))
}

async function boot(include, after = '') {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(include)) await db.exec(runnable(readMigration(f)))
  if (after) await db.exec(runnable(after))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('ph1', '手機', 'k2', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('pc2', '別人的機', 'k3', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_via) values
      ('web1', 'Chrome', 'web:one', 'bell-web1', 'member', '${T1}', '${U1}', 'active', 'Chrome', 'web', 'web', 'web-login'),
      ('web2', 'Firefox', 'web:two', 'bell-web2', 'member', '${T2}', '${U2}', 'active', 'Firefox', 'web', 'web', 'web-login');
    insert into relay.rooms(id, name, created_by, tenant_id) values ('groom0000001', '群', 'pc1', '${T1}'), ('groom0000002', '另一群', 'pc2', '${T2}');
    insert into relay.room_members(room_id, member) values
      ('groom0000001', '~u:${U1}'), ('groom0000001', 'pc2~claude'),
      ('groom0000002', '~u:${U2}');`)
  return async room => (await db.query(`select relay.room_bells($1) r`, [room])).rows[0].r.slice().sort()
}

test('#4390 靜態：新定義沒有排除網頁節點；回復檔的函式和套用前（網頁登入那支 migration）逐字相同', () => {
  assert.ok(!squash(mig).includes("'web'"))
  assert.equal(bellsBody(down), bellsBody(readMigration(PREV)))
  assert.notEqual(bellsBody(mig), bellsBody(down))
})

test('#4390 實跑：真人成員的帳號有開著的網頁，群組門鈴多網頁那一個；別人的網頁不會收到', { skip }, async () => {
  const bells = await boot(f => f <= F)
  assert.deepEqual(await bells('groom0000001'), ['bell-pc1', 'bell-pc2', 'bell-ph1', 'bell-web1'])
  assert.deepEqual(await bells('groom0000002'), ['bell-pc2', 'bell-web2'])
})

test('#4390 實跑：沒有網頁節點的群組，回傳和改之前一樣', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot(f => f <= F)
  for (const b of [before, after]) assert.deepEqual(await b('groom0000009'), [])
  const room1Before = await before('groom0000001')
  assert.deepEqual(room1Before, ['bell-pc1', 'bell-pc2', 'bell-ph1'])
  assert.deepEqual((await after('groom0000001')).filter(t => !t.startsWith('bell-web')), room1Before)
})

test('#4390 實跑：回復檔套回去，門鈴回到不含網頁', { skip }, async () => {
  const bells = await boot(f => f <= F)
  assert.ok((await bells('groom0000001')).includes('bell-web1'))
  const rolled = await boot(f => f <= F, down)
  assert.ok(!(await rolled('groom0000001')).includes('bell-web1'))
})
