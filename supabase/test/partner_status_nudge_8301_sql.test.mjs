import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { guest, pc, PHN, PID, post, skip, world } from './_retry_world.mjs'
import { readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261227100000_partner_status_nudge.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)

const ask = (w, who = pc) => w.call('status_nudge', post(who, { partner_id: PID }))
const nudged = async (w, who) => (await ask(w, who)).body.nudge
const age = (w, col, hours) => w.db.query(`update relay.partners set ${col} = now() - make_interval(hours => $2) where partner_id = $1`, [PID, hours])

test('#8301 狀態與最後寄出都超過 1 小時才提醒，提醒過 1 小時內不再提', { skip }, async () => {
  const w = await world()
  assert.equal(await nudged(w), true)
  assert.equal(await nudged(w), false)
  await age(w, 'last_status_nudge_at', 2)
  assert.equal(await nudged(w), true)
})

const roster = w => w.ok('roster', post(pc, { agents: [{ name: 'p01', status: 'busy', engine: 'claude', active_at: Date.now() }] }))

test('#8301 名單回報帶最後活動時間不算寄出：沒寄過信的忙碌夥伴照樣提醒', { skip }, async () => {
  const w = await world()
  await roster(w)
  const { rows } = await w.db.query('select last_active_at from relay.partners where partner_id = $1', [PID])
  assert.ok(Date.now() - Date.parse(rows[0].last_active_at) < 60_000, '名單回報有寫最後活動時間')
  assert.equal(await nudged(w), true)
})

for (const [how, send] of [
  ['直接寄信', w => w.ok('send', post(pc, { to_node: PHN, from_agent: 'p01', body: '回報' }))],
  ['群組發言', w => w.ok('room_post', post(pc, { room: w.room, from_agent: 'p01', body: '收到' }))],
]) {
  test(`#8301 1 小時內${how}過就不提醒，超過才提醒`, { skip }, async () => {
    const w = await world()
    await roster(w)
    await send(w)
    assert.equal(await nudged(w), false)
    await age(w, 'last_sent_at', 2)
    assert.equal(await nudged(w), true)
  })
}

test('#8301 最近回報過狀態就不提醒', { skip }, async () => {
  const w = await world()
  await w.call('partner_status', post(pc, { partner_id: PID, text: '忙' }))
  assert.equal(await nudged(w), false)
  await age(w, 'status_at', 2)
  assert.equal(await nudged(w), true)
})

test('#8301 別台的夥伴問不到提醒，也不會佔掉這一小時的名額', { skip }, async () => {
  const w = await world()
  assert.equal(await nudged(w, guest), false)
  assert.equal(await nudged(w), true)
})

test('#8301 回退後函式與欄位都拿掉，重跑升級可用', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  const cols = async () => (await w.db.query("select 1 from information_schema.columns where table_schema='relay' and table_name='partners' and column_name in ('last_sent_at','last_status_nudge_at')")).rows.length
  assert.equal(await cols(), 0)
  await w.db.exec(mig)
  assert.equal(await cols(), 2)
})
