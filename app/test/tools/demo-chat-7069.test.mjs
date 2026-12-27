import test from 'node:test'
import assert from 'node:assert/strict'
import { DEMO_CHATS } from '../../../site_demo/lib/demo-backend.mjs'
import { demoCore, demoInvoke } from '../helpers/demo-home.mjs'

test('#7069 示範站首頁：三位夥伴的對話打開都有內容，順序是舊的在前', async () => {
  const { core, friend } = await demoCore()
  for (const [key, rows] of Object.entries(DEMO_CHATS)) {
    const f = friend(...key.split('|'))
    assert.ok(f, `示範名單要有 ${key}`)
    assert.equal(await core.syncHistory(f.id, { force: true }), rows.length)
    assert.deepEqual(core.logOf(f.id).map(m => [m.k, m.text]), rows.map(r => [r.dir, r.body]))
  }
})

test('#7069 示範站送出訊息：留在對話裡、標成已送達，重讀往來記錄不會多一則；別人的對話不受影響', async () => {
  const { core, friend } = await demoCore()
  const f = friend('Q', '審稿'), other = friend('P', 'demo')
  await core.syncHistory(f.id, { force: true })
  assert.deepEqual(await core.send(f.id, '明天早上寄'), { ok: true })
  await core.refreshSentStatus('force')
  await core.syncHistory(f.id, { force: true })
  const mine = core.logOf(f.id).filter(m => m.text === '明天早上寄')
  assert.equal(mine.length, 1)
  assert.equal(core.logOf(f.id).at(-1).text, '明天早上寄')
  assert.ok(mine[0].deliveredAt)
  await core.syncHistory(other.id, { force: true })
  assert.equal(core.logOf(other.id).length, DEMO_CHATS['P|demo'].length)
})

test('#7069 示範站傳送震動：成功，對話留一行紀錄，沒有英文指令名', async () => {
  const { core, friend } = await demoCore()
  const f = friend('P', '報表')
  assert.deepEqual(await core.nudge(f.id), { ok: true })
  const last = core.logOf(f.id).at(-1)
  assert.equal(last.nudge, true)
  assert.doesNotMatch(last.text, /command|relay_/)
})

test('#7069 往上看更早的往來：到底就停', async () => {
  const { core, friend } = await demoCore()
  const f = friend('P', 'demo')
  await core.syncHistory(f.id, { force: true })
  assert.equal((await core.loadOlder(f.id)).more, false)
  assert.equal(core.logOf(f.id).length, DEMO_CHATS['P|demo'].length)
})

test('#7069 只有首頁那一頁接上會記住訊息的假後台，其他單格照各自的假資料', async () => {
  const rows = await demoInvoke(false)('relay_chat_history', { node: 'P', agent: 'demo' })
  assert.deepEqual(rows, { messages: [] })
})
