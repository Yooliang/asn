import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { get, guest, pc, PC, phone, PID, post, skip, world } from './_retry_world.mjs'
import { readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261226700000_partner_status.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)

const rowOf = async (w, who) => (await w.ok('list', get(who))).members.find(m => m.id === PC).agents.find(a => a.partner_id === PID)
const memberOf = async (w, who) => (await w.ok('room_list', get(who))).rooms.find(r => r.id === w.room).members.find(m => m.partner_id === PID || (m.mine === false && m.member_kind === 'ai'))
const say = (w, text, who = pc) => w.call('partner_status', post(who, { partner_id: PID, text }))

test('#8301 夥伴回報狀態：自己的名單與同群組別人的成員清單都看得到，再報一次就換掉，空字串清掉', { skip }, async () => {
  const w = await world()
  assert.equal((await say(w, '  審 #7788\n第二行  ')).status, 200)
  const row = await rowOf(w, phone)
  assert.equal(row.status_text, '審 #7788 第二行')
  assert.ok(Date.now() - Date.parse(row.status_at) < 60_000)
  assert.equal((await memberOf(w, guest)).status_text, '審 #7788 第二行')
  await say(w, '改測試')
  assert.equal((await rowOf(w, phone)).status_text, '改測試')
  assert.equal((await say(w, '')).status, 200)
  assert.equal((await rowOf(w, phone)).status_text, undefined)
  assert.equal((await memberOf(w, guest)).status_text, undefined)
})

test('#8301 超過 24 小時的狀態不再帶出來', { skip }, async () => {
  const w = await world()
  await say(w, '很久以前')
  await w.db.query("update relay.partners set status_at = now() - interval '25 hours' where partner_id = $1", [PID])
  assert.equal((await rowOf(w, phone)).status_text, undefined)
  assert.equal((await memberOf(w, guest)).status_text, undefined)
})

test('#8301 只能改自己那台上的夥伴；超過 60 字不收', { skip }, async () => {
  const w = await world()
  for (const who of [phone, guest]) assert.equal((await say(w, '冒名', who)).status, 404)
  assert.equal((await say(w, '字'.repeat(61))).status, 400)
  assert.equal((await say(w, '字'.repeat(60))).status, 200)
  assert.equal((await rowOf(w, phone)).status_text, '字'.repeat(60))
})

test('#8301 回復檔：套回去欄位與函式都拿掉，成員清單照舊；再套一次又能用', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  assert.equal((await w.db.query("select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'partners' and column_name like 'status_%'")).rows[0].n, 0)
  assert.equal((await memberOf(w, guest)).status_text, undefined)
  await w.db.exec(mig)
  assert.equal((await say(w, '回來了')).status, 200)
})
