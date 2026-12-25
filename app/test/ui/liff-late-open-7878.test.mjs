import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'

const rooms = ['甲', '乙'].map((name, i) => ({ id: `r${i}`, name, members: [{ member: '~u:a' }], mine: [{ member: '~u:a', unread: 0 }], last_body: '好', last_seq: 1, read_seq: 1 }))
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }

async function onList() {
  const waiting = []
  let slow = false
  const hostCall = cmd => {
    if (cmd !== 'relay_rooms') return Promise.resolve({ messages: [] })
    return slow ? new Promise(r => waiting.push(() => r({ rooms }))) : Promise.resolve({ rooms })
  }
  const app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1 })
  await app.open({ kind: 'list' })
  slow = true
  return { app, flush: async (next = 'shift') => { while (waiting.length) { waiting[next]()(); await settle() } } }
}

test('#7878 點群組還沒打開就返回：清單讀回來後停在清單', async () => {
  const { app, flush } = await onList()
  void app.go({ kind: 'room', id: 'r0' })
  void app.open({ kind: 'list' })
  await flush()
  assert.deepEqual([app.state.page, app.state.list], ['list', 'ready'])
})

test('#7878 點甲、返回、點乙：甲最後才讀回來也停在乙', async () => {
  const { app, flush } = await onList()
  void app.go({ kind: 'room', id: 'r0' })
  void app.open({ kind: 'list' })
  void app.go({ kind: 'room', id: 'r1' })
  await flush('pop')
  assert.deepEqual([app.state.page, app.state.room], ['room', 'r1'])
})

test('#7878 只點一次照常進群組', async () => {
  const { app, flush } = await onList()
  void app.go({ kind: 'room', id: 'r0' })
  await flush()
  assert.deepEqual([app.state.page, app.state.room], ['room', 'r0'])
})

test('#7878 在甲送出、換到乙才知道沒送到：提示留在甲，不出現在乙', async () => {
  let lose
  const hostCall = cmd => (cmd === 'relay_rooms' ? Promise.resolve({ rooms }) : cmd === 'relay_room_read' ? Promise.resolve({ messages: [] }) : new Promise((_, no) => { lose = () => no(new Error('offline')) }))
  const app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1 })
  await app.open({ kind: 'list' })
  await app.go({ kind: 'room', id: 'r0' })
  const sent = app.send('給甲的話')
  await app.go({ kind: 'room', id: 'r1' })
  lose()
  assert.equal(await sent, false)
  assert.equal(app.state.bar, null)
  assert.match(JSON.stringify(app.hub.view('r0')), /沒有送到/)
})
