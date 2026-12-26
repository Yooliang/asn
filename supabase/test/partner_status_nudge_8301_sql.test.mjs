import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { guest, pc, PID, post, skip, world } from './_retry_world.mjs'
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

test('#8301 最近回報過狀態或最近寄過信就不提醒', { skip }, async () => {
  const w = await world()
  await w.call('partner_status', post(pc, { partner_id: PID, text: '忙' }))
  assert.equal(await nudged(w), false)
  await age(w, 'status_at', 2)
  await w.db.query('update relay.partners set last_active_at = now() where partner_id = $1', [PID])
  assert.equal(await nudged(w), false)
  await age(w, 'last_active_at', 2)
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
  const cols = async () => (await w.db.query("select 1 from information_schema.columns where table_schema='relay' and table_name='partners' and column_name='last_status_nudge_at'")).rows.length
  assert.equal(await cols(), 0)
  await w.db.exec(mig)
  assert.equal(await cols(), 1)
})
