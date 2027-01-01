import { test } from 'node:test'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'

const AT = new Date().toISOString(), PID = 'p_' + '1'.repeat(20)
const members = [{ key: '~u:me', member: '~u:me', label: '我', member_kind: 'human', mine: true }, { key: 'x:1', label: '阿明', member_kind: 'human' }]
const msg = seq => ({ seq, from: 'x:1', relation: 'other', from_kind: 'human', from_label: '阿明', body: `第 ${seq} 句`, at: AT })
const room = (last, unread) => ({ rooms: [{ id: 'g1', name: '小組', members, mine: [{ member: '~u:me', unread }], last_seq: last, created_at: AT, last_at: AT, last_body: `第 ${last} 句`, last_from_name: '阿明' }] })

test('#8449 看著夥伴時群組來了兩句，按叉叉、或從選單一次關好幾個，換上來的群組未讀跟著消', async () => {
  const table = {
    relay_list: { members: [{ id: 'W', agents: [{ name: '佩佩', status: 'idle', partner_id: PID, cwd_label: 'x' }] }] }, relay_inbox: { messages: [] }, relay_chat_history: { messages: [] },
    relay_read_sync: { marks: {} }, relay_rooms: room(1, 0), relay_room_read: { messages: [msg(1)], last_seq: 1 }, relay_group: { confirms: [] }, window_watched: true, main_visible: true, relay_sent_status: [],
    store_load: storeWithMe(tableFor({ name: 'live', page: '', state: { signedIn: true } }), deskMe({ tabs: ['room:g1', `W/${PID}`], active: `W/${PID}` })),
  }
  const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table })
  page.doc.hasFocus = () => true
  const tabs = () => [...page.doc.querySelectorAll('.ctab')]
  const unread = () => Number(tabs()[0]?.querySelector('.unread')?.textContent ?? 0)
  await waitFor(() => tabs().length === 2, { timeout: 8000, what: '兩個分頁' })
  page.answer({ relay_rooms: room(3, 2), relay_room_read: { messages: [msg(2), msg(3)], last_seq: 3 } })
  await page.emit('relay-bell', { kind: 'room' })
  await waitFor(() => unread() === 2, { timeout: 8000, what: '群組未讀兩句' })
  const { applyChatTabClose } = await import('../../ui/pages/list/chat-open.mjs')
  const { logs, ui } = await import('../../ui/pages/list/core-roster.mjs')
  const both = [...ui.tabs], friend = ui.active
  tabs()[1].querySelector('.ctab-x').dispatchEvent(new page.win.Event('click', { bubbles: true }))
  await waitFor(() => tabs().length === 1 && tabs()[0].classList.contains('on') && unread() === 0, { timeout: 5000, what: '群組換上來而且未讀消掉' })
  applyChatTabClose({ tabs: both, active: friend })
  page.answer({ relay_rooms: room(4, 1), relay_room_read: { messages: [msg(4)], last_seq: 4 } })
  await page.emit('relay-bell', { kind: 'room' })
  await waitFor(() => unread() === 1 && logs['room:g1'].some(m => m.seq === 4), { timeout: 8000, what: '又有未讀，內容也讀進來了' })
  applyChatTabClose({ tabs: ['room:g1'], active: 'room:g1' })
  await waitFor(() => tabs().length === 1 && unread() === 0, { timeout: 5000, what: '一次關好幾個也消掉' })
})
