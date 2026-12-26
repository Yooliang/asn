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
  assert.doesNotMatch(JSON.stringify(app.roomView().log), /給甲的話/)
  await app.go({ kind: 'room', id: 'r0' })
  assert.match(JSON.stringify(app.roomView().log), /給甲的話/)
})

test('#7878 按了加入群組又返回：停在清單，加入後清單看得到那個群組', async () => {
  let joined = false, accept
  const hostCall = (cmd, args) => {
    if (cmd === 'relay_rooms') return Promise.resolve({ rooms: joined ? rooms : [] })
    if (args?.action === 'group_invite_accept') return new Promise(ok => { accept = () => { joined = true; ok({ room_id: 'r0' }) } })
    return Promise.resolve({ room_name: '甲', inviter_name: '王' })
  }
  const app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1 })
  await app.open({ kind: 'invite', id: 'AbCdEf0123456789_-xyz' })
  void app.join()
  await app.open({ kind: 'list' })
  accept()
  await settle()
  assert.equal(app.state.page, 'list')
  assert.deepEqual(app.state.rooms.map(r => r.id), ['r0', 'r1'])
})
