import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { compatWorlds } from './_dm_world.mjs'
import { P1, W1 } from './_dm_fixture.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const kinds = list => list.map(m => m.kind).filter(k => k?.startsWith('sys:'))

test('#8685 兩人對話打開後：網頁收得到小字、只收一次；電腦的收發橋照舊收不到', { skip }, async () => {
  const w = await world()
  await w.ai1.send(await personAlias(w), null, '先開對話')
  const note = await w.ok(w.e.call(W1, null, 'chat_note', { partner_id: P1, code: 'handover_ok' }))
  assert.equal(note.notify, 'sent')
  assert.deepEqual([kinds(await w.web.recv()), kinds(await w.web.recv())], [['sys:handover_ok'], []])
  assert.deepEqual(kinds(await w.w1.pull()), [])
  assert.deepEqual(kinds(await w.phone.recv()), ['sys:handover_ok'])
})

test('#8685 兩人對話打開後：一小時以前的小字不湧進網頁，回信照收', { skip }, async () => {
  const w = await world()
  await w.ai1.send(await personAlias(w), null, '回信')
  await w.ok(w.e.call(W1, null, 'chat_note', { partner_id: P1, code: 'handover_ok' }))
  await w.db.exec(`update relay.room_messages set at = at - interval '61 minutes'`)
  assert.deepEqual((await w.web.recv()).map(m => m.kind ?? m.body), ['回信'])
})

test('#8685 打開兩人對話以前寫、還沒收的小字：打開後網頁照樣收得到，電腦的收發橋收不到', { skip }, async () => {
  const w = await world({ on: false })
  assert.equal((await w.ok(w.e.call(W1, null, 'chat_note', { partner_id: P1, code: 'ask_allowed' }))).notify, 'sent')
  await w.turn(true)
  const got = await w.web.recv()
  assert.deepEqual(kinds(got), ['sys:ask_allowed'])
  await w.web.ack(got.map(m => m.id))
  assert.deepEqual([kinds(await w.web.recv()), kinds(await w.w1.pull())], [[], []])
})

async function personAlias(w) {
  return (await w.db.query(`select public.asn_person_alias(owner_user) a from relay.nodes where id = $1`, [W1])).rows[0].a
}
