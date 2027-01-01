import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const S1 = '00000000-0000-4000-8000-000000000001'
const H1 = 'a'.repeat(64)

async function boot() {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '擁有者', '{"dm_rooms": false}'), ('${T2}', '${U2}', '別人', '{"dm_rooms": false}');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const web = (await one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true)`, [U1, S1, H1])).node.id
  const send = async signed => {
    const r = await one(`public.asn_relay_send($1, '網頁', 'pc1', null, '你好', null, null, $2::uuid, false)`, [web, signed])
    assert.ok(r.id, JSON.stringify(r))
    return (await db.query('select owner_signed from relay.messages where id = $1::uuid', [r.id])).rows[0].owner_signed
  }
  return { send }
}

test('#4384 網頁寄的信：帶著本人簽章（登入的本人）就標本人寄的；沒帶或是別人的簽章就不標', { skip }, async () => {
  const { send } = await boot()
  assert.equal(await send(U1), true)
  assert.equal(await send(null), false)
  assert.equal(await send(U2), false)
})
