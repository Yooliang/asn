import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261227110000_group_create_retry_full.sql'
const PREV = '20261214900000_group_name_check.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const CREATE = 'asn_relay_group_create'
const fnOf = sql => sql.match(new RegExp(`create or replace function public\\.${CREATE}\\([\\s\\S]*?\\n\\$function\\$;`, 'i'))[0]

test('靜態：只重新定義建立群組這一支，前一版是最後一個改它的，回復檔逐字相同，不刪資料', () => {
  assert.equal(files.filter(f => f < F && new RegExp(`create or replace function\\s+public\\.${CREATE}\\s*\\(`, 'i').test(readMigration(f))).at(-1), PREV)
  assert.equal(fnOf(down), fnOf(readMigration(PREV)))
  for (const sql of [mig, down]) {
    assert.equal(sql.match(/create or replace function/gi).length, 1)
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.deepEqual(destructiveParts(sql), [])
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const D1 = 'phn7a1', D2 = 'oth3c4'
const MAX = 20
const gid = n => 'g' + n.toString(16).padStart(12, '0')

async function boot(list = files) {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...list.map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${D1}', '手機', 'k1', 'bell-1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${D2}', '電腦', 'k2', 'bell-2', 'member', '${T2}', '${U2}', 'active', '電腦');`)
  return db
}
const create = async (db, id, name = '財務小組', [user, node] = [U1, D1]) =>
  (await db.query(`select public.${CREATE}(p_user => $1, p_node => $2, p_name => $3, p_id => $4) r`, [user, node, name, id])).rows[0].r
const fill = async (db, n) => { for (let i = 1; i <= n; i++) assert.equal((await create(db, gid(i), `群組${i}`)).id, gid(i)) }
const mine = async db => (await db.query(`select count(*)::int n from relay.rooms where created_by_user = $1`, [U1])).rows[0].n
const taken = { error: 'id_taken' }, full = { error: 'room_limit' }

test('#8338 自己的第 20 個群組建好了但回應沒傳回來：再按一次回「編號用過了」，不說到上限，也不多一個', { skip }, async () => {
  const db = await boot()
  await fill(db, MAX)
  assert.deepEqual(await create(db, gid(MAX), `群組${MAX}`), taken)
  assert.deepEqual(await create(db, gid(MAX), '改了名字'), taken)
  assert.equal(await mine(db), MAX)
})

test('#8338 真的滿 20 個：換新編號、沒帶編號都照舊說到上限', { skip }, async () => {
  const db = await boot()
  await fill(db, MAX)
  assert.deepEqual(await create(db, gid(99)), full)
  assert.deepEqual(await create(db, null), full)
  assert.equal(await mine(db), MAX)
})

test('#8338 滿了的人拿別人的群組編號來試：跟沒人用過的編號回答一樣，試不出來', { skip }, async () => {
  const db = await boot()
  assert.equal((await create(db, gid(500), '別人的群組', [U2, D2])).id, gid(500))
  await fill(db, MAX)
  assert.deepEqual(await create(db, gid(500)), await create(db, gid(501)))
  assert.deepEqual(await create(db, gid(500)), full)
})

test('還沒滿的時候照舊：自己的、別人的編號重複都建不起來，名字不對先擋', { skip }, async () => {
  const db = await boot()
  assert.equal((await create(db, gid(500), '別人的群組', [U2, D2])).id, gid(500))
  await fill(db, 1)
  assert.deepEqual(await create(db, gid(1)), taken)
  assert.deepEqual(await create(db, gid(500)), taken)
  assert.deepEqual(await create(db, gid(1), ' '), { error: 'bad_request' })
  assert.deepEqual(await create(db, 'a b'), { error: 'bad_request' })
  assert.deepEqual(await create(db, gid(1), '財務小組', [U2, D1]), { error: 'forbidden' })
  assert.equal(await mine(db), 1)
})

const catalog = async db => (await db.query(`select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) def,
    p.proacl::text acl, pg_get_userbyid(p.proowner) owner
  from pg_proc p where p.pronamespace in ('public'::regnamespace, 'relay'::regnamespace) and p.prokind = 'f' order by 1`)).rows

test('只換這一支的內容，授權不變；回復檔套完跟之前一模一樣，再套一次也行', { skip }, async () => {
  const db = await boot(files.filter(f => f < F))
  const before = await catalog(db)
  await db.exec(mig)
  const after = await catalog(db)
  const changed = after.filter((g, i) => g.def !== before[i].def)
  assert.deepEqual(changed.map(g => g.sig.replace(/\(.*/, '')), [CREATE])
  assert.deepEqual(after.map(({ sig, acl, owner }) => [sig, acl, owner]), before.map(({ sig, acl, owner }) => [sig, acl, owner]))
  await db.exec(down)
  assert.deepEqual(await catalog(db), before)
  await db.exec(mig)
  assert.deepEqual(await catalog(db), after)
})
