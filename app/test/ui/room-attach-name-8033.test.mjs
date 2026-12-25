import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { isRoomChat, roomIdOf } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { createSendAttachTo } from '../../ui/lib/photo/attach-send.mjs'
import { failWithName } from '../../ui/lib/photo/photo.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const ME = '~u:aaaa'
const FAIL = '群組暫時無法使用，晚點再試。'
const ROOMS = { rooms: [{ id: 'r1', name: '案子', members: [{ member: ME }], mine: [{ member: ME, unread: 0 }], last_seq: 0, read_seq: 0, last_at: '2026-12-24T01:00:00Z' }] }
const call = async cmd => {
  if (cmd === 'relay_rooms') return ROOMS
  if (cmd === 'relay_room_read') return { messages: [] }
  if (cmd === 'relay_send_attachment') throw new Error('internal')
  return {}
}
const files = [{ kind: 'file', name: 'a.txt', data: 'YQ==' }, { kind: 'file', name: 'b.txt', data: 'Yg==' }]
const said = log => log.filter(x => x.k === 'sys').map(x => x.text)
const EACH = [`沒有傳出去：a.txt（${FAIL}）`, `沒有傳出去：b.txt（${FAIL}）`]

test('#8033 群組傳兩個檔案都沒傳出去：名單頁的訊息串各寫檔名和原因；重送又失敗也有檔名', async () => {
  const hub = createRoomHub({ invoke: call, groupApi: {}, selfNode: 'n1', windowName: 'n1-ASN' })
  await hub.refresh()
  const body = /export const sendAttachTo = (async \(id, item, caption, done\) => \{[\s\S]*?\n\})/.exec(jsSource('ui/pages/list/list.js'))[1]
  const scope = { attachOne: createSendAttachTo({ hub, getCore: () => null, afterRoomPost() {} }), isRoomChat, roomIdOf, hub, failWithName, pushLog() {} }
  const send = new Function(...Object.keys(scope), `return ${body}`)(...Object.values(scope))
  for (const f of files) await send('room:r1', f, '')
  assert.deepEqual(said(hub.view('r1')), EACH)
  await send('room:r1', files[0], '')
  assert.deepEqual(said(hub.view('r1')), [...EACH, EACH[0]])
})

test('#8033 LINE 入口：訊息串和狀態列都寫檔名', async () => {
  const app = createLiffApp({ hostCall: call, nav() {}, log() {}, every: () => 1, screen: { visible: () => true } })
  await app.open(liffRoute('/c/r1'))
  for (const f of files) assert.equal(await app.attach(f, '', () => {}), false)
  assert.deepEqual(said(app.roomView().log), EACH)
  assert.equal(app.roomView().bar.text, EACH[1])
})
