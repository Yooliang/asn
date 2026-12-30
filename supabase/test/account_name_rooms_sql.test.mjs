import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const F = '20261225030000_account_name_rooms'
const MIG = read(`migrations/${F}.sql`), DOWN = read(`rollback/${F}_down.sql`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const ME = '11111111-1111-1111-1111-111111111111', YOU = '22222222-2222-2222-2222-222222222222'

async function world(sql = MIG) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, owner_name text not null default '朋友');
    create table relay.room_members(room_id text, member text, user_id uuid, display_name text, left_at timestamptz, primary key (room_id, member));
    insert into relay.tenants values (gen_random_uuid(), '${ME}', '牧陽'), (gen_random_uuid(), '${YOU}', '牧陽');
    insert into relay.room_members values
      ('g1', '~u:${ME}', '${ME}', '牧陽', null), ('g2', '~u:${ME}', '${ME}', '還沒改名前的名字', null),
      ('g1', '~u:${YOU}', '${YOU}', '牧陽', null), ('g1', 'n1~小明', '${ME}', '牧陽', null), ('g1', '~owner', null, null, null);`)
  await db.exec(sql)
  const rows = async () => Object.fromEntries((await db.query('select room_id, member, display_name from relay.room_members')).rows
    .map(r => [`${r.room_id} ${r.member.replace(ME, 'ME').replace(YOU, 'YOU')}`, r.display_name]))
  const rename = async (name, dflt = null) => (await db.query('select public.asn_account_name($1, $2, $3) r', [ME, name, dflt])).rows[0].r
  return { db, rows, rename }
}

test('#7779 實跑：改帳號名，自己在每個群組的名字一起改；別人、自己的 AI、沒有抄名字的那列都不動', { skip }, async () => {
  const w = await world()
  assert.deepEqual(await w.rename(' Mia '), { name: 'Mia' })
  assert.deepEqual(await w.rows(), { 'g1 ~u:ME': 'Mia', 'g2 ~u:ME': 'Mia', 'g1 ~u:YOU': '牧陽', 'g1 n1~小明': '牧陽', 'g1 ~owner': null })
})

test('#7779 實跑：在某個群組另外取的名字不會被帳號名蓋掉；只讀名字、不合格的名字什麼都不改', { skip }, async () => {
  const w = await world()
  await w.db.exec(`update relay.room_members set display_name = '社長' where room_id = 'g2'`)
  await w.rename(null)
  assert.deepEqual(await w.rename('x'.repeat(41)), { error: 'bad_request' })
  assert.equal((await w.rows())['g1 ~u:ME'], '牧陽')
  await w.rename('Mia')
  const r = await w.rows()
  assert.deepEqual([r['g1 ~u:ME'], r['g2 ~u:ME']], ['Mia', '社長'])
})

test('#7779 實跑：第一次登入帶來的預設名字也一起改', { skip }, async () => {
  const w = await world()
  await w.db.exec(`update relay.tenants set owner_name = '朋友' where owner_user = '${ME}'; update relay.room_members set display_name = '朋友' where user_id = '${ME}' and member like '~u:%'`)
  assert.deepEqual(await w.rename(null, '小真'), { name: '小真' })
  assert.equal((await w.rows())['g1 ~u:ME'], '小真')
})

test('#7779 遷移補一次：已經改過名、群組裡還是舊名字的改成現在的；回復檔只退回函式', { skip }, async () => {
  assert.equal((await (await world()).rows())['g2 ~u:ME'], '牧陽')
  const fresh = await world('')
  await fresh.db.exec(`update relay.tenants set owner_name = '朋友' where owner_user = '${ME}'`)
  const before = (await fresh.rows())['g1 ~u:ME']
  await fresh.db.exec(MIG)
  assert.equal((await fresh.rows())['g1 ~u:ME'], before)
  const w = await world(MIG + DOWN)
  await w.rename('Mia')
  assert.equal((await w.rows())['g1 ~u:ME'], '牧陽')
})

closeAtEnd()
