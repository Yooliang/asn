import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readMigration } from '../tools/schema-lib.mjs'
import { compatWorlds } from './_dm_world.mjs'
import { one, all, U1, PHN, PC, W1, W2, P1 } from './_dm_fixture.mjs'
import fs from 'node:fs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const F = '20270101941500_old_send_report_since.sql'
const mig = readMigration(F)
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const first = readMigration('20261231941500_old_send_count.sql')
const settled = () => new Promise(r => setTimeout(r, 30))
const sent = r => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id }
const report = (w, p_days) => w.rpc('asn_relay_old_send_report', { p_days })

test('#9415 靜態：版本號沒撞；在交易裡；沒有註釋；三支函式和表都收回一般角色', () => {
  assert.equal(fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
  assert.match(first, /^alter table relay\.old_send_daily enable row level security;$/m)
  for (const what of ['relay.old_send_daily', 'function relay.old_send_route(text, uuid)', 'function public.asn_relay_old_send_count(text, uuid)', 'function public.asn_relay_old_send_report(integer)']) {
    assert.ok(first.includes(`revoke all on ${what} from public, anon, authenticated;`), what)
  }
  for (const sql of [mig, down]) {
    assert.ok(sql.includes('revoke all on function public.asn_relay_old_send_report(integer) from public, anon, authenticated;'))
    assert.ok(sql.includes('grant execute on function public.asn_relay_old_send_report(integer) to service_role;'))
  }
})

test('#9415 查詢：查的天數裡都沒有舊格式，照樣每天列出 0，分得出歸零和沒在記', { skip }, async () => {
  const w = await world()
  assert.deepEqual((await report(w, 7)).days, [], '還沒開始記')
  sent(await w.ai1.send(W2, 'p02', '十天前的舊格式'))
  await settled()
  await w.db.exec("update relay.old_send_daily set day = day - 10; update relay.room_messages set at = at - interval '10 days'")
  const { room } = await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))
  await w.ok(w.e.call(PC, U1, 'room_post', { room, body: '今天只有新格式' }))
  const { days, senders } = await report(w, 7)
  assert.equal(days.length, 7)
  assert.deepEqual([days[0].day, days.at(-1).day], [await one(w.db, "select ((now() at time zone 'utc')::date - 6)::text"), await one(w.db, "select ((now() at time zone 'utc')::date)::text")])
  assert.ok(days.every(d => d.old === 0 && Number(d.old_share) === 0))
  assert.deepEqual(days.map(d => d.new), [0, 0, 0, 0, 0, 0, 1])
  assert.deepEqual(senders, [])
  assert.equal((await report(w, 14)).days.length, 11)
})

test('#9415 記數只認寄件那台：拿別台的信件編號來記，查不到也不記', { skip }, async () => {
  const w = await world()
  const inRoom = sent(await w.ai1.send(W2, 'p02', '進房間'))
  const legacy = sent(await w.ai1.send(W2, 'nobody', '找不到視窗'))
  await settled()
  const before = await all(w.db, 'select node, route, n from relay.old_send_daily order by route')
  assert.deepEqual(before.map(r => [r.node, r.route, r.n]), [[W1, 'no_window', 1], [W1, 'room', 1]])
  for (const id of [inRoom, legacy]) {
    assert.deepEqual(await w.rpc('asn_relay_old_send_count', { p_node: W2, p_msg_id: id }), { error: 'not_found' })
  }
  assert.deepEqual(await all(w.db, 'select node, route, n from relay.old_send_daily order by route'), before)
  assert.deepEqual(await w.rpc('asn_relay_old_send_count', { p_node: W1, p_msg_id: legacy }), { route: 'no_window' })
  assert.equal(await one(w.db, "select n from relay.old_send_daily where route = 'no_window'"), 2)
})

test('#9415 列層權限開著；回復後回到上一版，重套一樣', { skip }, async () => {
  const w = await world()
  assert.equal(await one(w.db, "select relrowsecurity from pg_class where oid = 'relay.old_send_daily'::regclass"), true)
  sent(await w.ai1.send(W2, 'p02', '十天前'))
  await settled()
  await w.db.exec('update relay.old_send_daily set day = day - 10')
  assert.equal((await report(w, 7)).days.length, 7)
  await w.db.exec(down)
  assert.deepEqual((await report(w, 7)).days, [], '上一版的行為')
  await w.db.exec(mig)
  await w.db.exec(mig)
  assert.equal((await report(w, 7)).days.length, 7)
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await one(w.db, `select has_function_privilege('${role}', 'public.asn_relay_old_send_report(integer)', 'execute')`), false)
  }
})
