import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { compatWorlds, fnOf } from './_dm_world.mjs'
import { all, one, PHN, U1, U2, W1 } from './_dm_fixture.mjs'

closeAtEnd()
const MIG = '20270101004500_dm_rooms_default_on.sql'
const mig = readMigration(MIG), down = readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`)
const { skip, world } = await compatWorlds()
const bodies = list => list.map(m => m.body)
const isOn = (w, user) => one(w.db, 'select relay.dm_rooms_on($1)', [user])
const unset = w => w.db.exec("update relay.tenants set features = features - 'dm_rooms'")
const alias = w => one(w.db, 'select public.asn_person_alias($1)', [U1])
const finish = async (w, fn) => {
  let next = null
  do {
    const r = await one(w.db, `select relay.${fn}($1, $2)`, [U1, next])
    assert.equal(r.ok, true, JSON.stringify(r))
    next = r.next
  } while (next)
}

test('#3069 靜態：只換開關與改開關的兩支函式；回復檔逐字換回上一版；不刪資料', () => {
  const FNS = ['relay.dm_rooms_on', 'public.asn_relay_dm_rooms_set'], prev = readMigration('20261227500000_dm_room_schema.sql')
  for (const sql of [mig, down]) {
    assert.deepEqual([...sql.matchAll(/create or replace function (\S+?)\(/g)].map(m => m[1]), FNS)
    assert.deepEqual(destructiveParts(sql), [])
    assert.doesNotMatch(sql, /--/)
  }
  assert.equal(fnOf(mig, FNS[0]).replace("when 'false'::jsonb then false else true end", "when 'true'::jsonb then true when 'false'::jsonb then false end"), fnOf(prev, FNS[0]))
  for (const fn of FNS) assert.equal(fnOf(down, fn), fnOf(prev, fn), fn)
})

test('#3069 沒設過的帳號預設就是開；明寫關的照舊關，拿掉覆寫回到開；沒有這個帳號是關；一般角色還是叫不到', { skip }, async () => {
  const w = await world({ on: false })
  assert.deepEqual([await isOn(w, U1), await isOn(w, U2)], [false, false], '測試帳號一開始明寫關')
  await unset(w)
  assert.deepEqual([await isOn(w, U1), await isOn(w, U2), await isOn(w, null), await isOn(w, '99999999-9999-9999-9999-999999999999')], [true, true, false, false])
  assert.equal((await w.ok(w.e.call(PHN, U1, 'room_list'))).dm_rooms, true, '手機知道要走對話')
  await w.turn(false)
  assert.deepEqual([await isOn(w, U1), await isOn(w, U2)], [false, true])
  assert.equal('dm_rooms' in await w.ok(w.e.call(PHN, U1, 'room_list')), false)
  assert.deepEqual(await w.turn(null), { ok: true, on: true })
  for (const [role, can] of [['anon', false], ['authenticated', false], ['service_role', true]]) assert.equal(await one(w.db, `select has_function_privilege('${role}', 'relay.dm_rooms_on(uuid)', 'execute')`), can, role)
})

test('#3069 改預設那一刻不搬舊信：路上那封照收一次，之後的寫進對話，記錄兩段接得起來；退回去再打開都不漏不重', { skip }, async () => {
  const w = await world({ on: false, upto: MIG })
  await unset(w)
  assert.equal(await isOn(w, U1), false, '套用前預設是關')
  await w.ok(w.phone.send(W1, 'p01', '改之前寄的'))
  await w.db.exec(runnable(mig))
  assert.equal(await isOn(w, U1), true)
  await w.ok(w.phone.send(W1, 'p01', '改之後寄的'))
  assert.deepEqual([await w.stored(), bodies(await w.letters())], [1, ['改之後寄的']], '新的只寫進對話')
  assert.deepEqual(bodies(await w.phone.history()), ['改之前寄的', '改之後寄的'])
  const first = await w.ai1.recv()
  assert.deepEqual(bodies(first), ['改之前寄的', '改之後寄的'])
  await w.ai1.ack(first.map(m => m.id))
  await w.ai1.send(await alias(w), null, '夥伴回一封')
  await w.ok(w.phone.send(W1, 'p01', '退回去之前還沒收的'))

  await w.db.exec(runnable(down))
  assert.equal(await isOn(w, U1), false)
  await finish(w, 'dm_rollback_step')
  assert.equal(Number((await all(w.db, 'select unreturned_letters n from relay.dm_migration_check($1)', [U1]))[0].n), 0)
  const second = await w.ai1.recv()
  assert.deepEqual(bodies(second), ['退回去之前還沒收的'])
  await w.ai1.ack(second.map(m => m.id))
  assert.deepEqual([bodies(await w.phone.recv()), bodies(await w.pc.recv())], [['夥伴回一封'], ['夥伴回一封']], '本人的每台各收一次')

  await w.db.exec(runnable(mig))
  assert.deepEqual(bodies(await w.ai1.recv()), [], '再打開也不重收')
  await w.ok(w.phone.send(W1, 'p01', '再打開之後寄的'))
  assert.deepEqual(bodies(await w.ai1.recv()), ['再打開之後寄的'])
  assert.deepEqual(bodies(await w.phone.history()), ['改之前寄的', '改之後寄的', '夥伴回一封', '退回去之前還沒收的', '再打開之後寄的'])
})

const shape = async w => [
  await all(w.db, 'select seq::int, body from relay.room_messages order by room_id, seq'),
  await all(w.db, 'select identity, read_seq::int from relay.room_members where identity is not null order by identity'),
]
const letters = [{ seq: 1, body: '新的' }, { seq: 2, body: '夥伴回的，本人還沒看' }]
const talk = async w => {
  await w.ok(w.phone.send(W1, 'p01', '新的'))
  await w.ai1.send(await alias(w), null, '夥伴回的，本人還沒看')
}
const oldOne = async w => {
  await w.ok(w.phone.send(W1, 'p01', '很早以前寄的'))
  await w.db.exec("update relay.messages set created_at = created_at - interval '2 days'")
}

for (const [how, off, on] of [
  ['單獨關這個帳號', w => w.turn(false), w => w.turn(true)],
  ['套回復檔', w => w.db.exec(runnable(down)), w => w.db.exec(runnable(mig))],
  ['套用之後才建立的帳號（還沒有開過的紀錄）直接套回復檔', async w => {
    await w.db.exec("delete from relay.account_events where event = 'dm_rooms_set'")
    await w.db.exec(runnable(down))
  }, w => w.db.exec(runnable(mig))],
]) {
  test(`#3069 預設打開過就算開過：${how}、寫回、再補搬舊信，已經用掉的序號不重編，還沒看的不變成看過`, { skip }, async () => {
    const w = await world({ on: false, upto: MIG })
    await unset(w)
    await oldOne(w)
    await w.db.exec(runnable(mig))
    await talk(w)
    const before = await shape(w)
    assert.deepEqual(before[0], letters)
    await off(w)
    await finish(w, 'dm_rollback_step')
    await finish(w, 'dm_migrate_step')
    await on(w)
    await finish(w, 'dm_migrate_step')
    const [now, read] = await shape(w)
    assert.deepEqual(now.slice(0, 2), letters)
    assert.deepEqual(read.find(r => r.identity === `u:${U1}`), before[1].find(r => r.identity === `u:${U1}`))
  })
}

test('#3069 預設改開之後才建立的帳號，關回去也算開過；開過的時間不早於建立', { skip }, async () => {
  const w = await world({ on: false })
  await unset(w)
  await w.db.exec("delete from relay.account_events where event = 'dm_rooms_set'")
  await w.turn(false)
  const events = await all(w.db, `select detail, at = (select created_at from relay.tenants where owner_user = $1) as born from relay.account_events where event = 'dm_rooms_set' order by id`, [U1])
  assert.deepEqual(events, [{ detail: { value: true, by: 'default' }, born: true }, { detail: { value: false }, born: false }])
  await w.turn(true)
  await w.turn(false)
  assert.equal((await all(w.db, `select 1 from relay.account_events where event = 'dm_rooms_set' and detail ->> 'by' = 'default'`)).length, 1, '只補一次')
})

test('#3069 套用時：預設打開的帳號各記一筆、已經開過的不重記、明寫關的不記；重套不多記', { skip }, async () => {
  const w = await world({ on: false, upto: MIG })
  await w.db.exec(`update relay.tenants set features = features - 'dm_rooms' where owner_user = '${U2}'`)
  await w.db.exec(runnable(mig))
  await w.db.exec(runnable(mig))
  const by = () => all(w.db, `select user_id, detail from relay.account_events where event = 'dm_rooms_set' order by id`)
  assert.deepEqual(await by(), [{ user_id: U2, detail: { value: true, by: 'default' } }])
})
