import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FID, reopenWithUnread } from '../helpers/unread-reopen-rig.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { deskMe } from '../smoke/smoke-me.mjs'
import { roomChatId } from '../../ui/lib/mobile/mobile-rooms.mjs'

const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await globalThis.Vue.nextTick() } }
const AT = new Date().toISOString(), ME = '~u:me'
const room = id => ({ id, name: id, is_host: true, last_seq: 2, last_at: AT, members: [{ key: ME, label: '小明', member_kind: 'human', role: 'owner', mine: true }], mine: [{ member: ME, unread: 0 }] })
const only = (...ids) => ({ relay_rooms: { rooms: ids.map(room), left_rooms: ['a', 'b'].filter(id => !ids.includes(id)).map(id => ({ id, name: id })), signed: true } })

test('#8711 退出群組後換上來的那位：視窗沒有焦點不算看過，有焦點就消掉未讀', async () => {
  const w = await reopenWithUnread({
    me: deskMe({ tabs: [FID, roomChatId('a'), roomChatId('b')], active: roomChatId('b') }), width: 1200,
    table: { ...only('a', 'b'), relay_room_read: { messages: [], last_seq: 2 }, relay_group: { confirms: [] } },
  })
  const { groupFlow, activateTab } = await import('../../ui/pages/list/chat-open.mjs')
  assert.equal(w.ui.active, roomChatId('b'))

  w.page.answer(only('a'))
  await w.refreshRooms('timer')
  activateTab(roomChatId('a'))
  await waitFor(() => w.ui.tabs.length === 2 && w.ui.active === roomChatId('a'), { what: '乙群組的分頁關掉' })
  assert.equal(w.unread(), 3)

  let focused = false
  w.page.doc.hasFocus = () => focused
  w.page.answer(only())
  groupFlow.openManage('a')
  await groupFlow.leave()
  await waitFor(() => w.ui.active === FID, { what: '換到隔壁那位' })
  await settle()
  assert.equal(w.unread(), 3, '視窗沒有焦點')

  w.page.answer(only('a'))
  await w.refreshRooms('timer')
  Object.assign(w.ui, { tabs: [FID, roomChatId('a')], active: roomChatId('a') })
  await settle()
  assert.equal(w.unread(), 3, '看著群組時那位照樣未讀')
  focused = true
  w.page.answer(only())
  groupFlow.openManage('a')
  await groupFlow.leave()
  await waitFor(() => w.ui.active === FID && w.unread() === 0, { timeout: 3000, what: '換上來的那位未讀消掉' })
})
