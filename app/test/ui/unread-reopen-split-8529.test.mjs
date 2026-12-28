import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FID, reopenWithUnread } from '../helpers/unread-reopen-rig.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { deskMe } from '../smoke/smoke-me.mjs'

const splitMe = () => { const me = deskMe({ tabs: [] }); return { ...me, winMode: 'split', session: { ...me.session, active: null, windows: [{ id: FID }, { id: 'room:g1' }] } } }

const room = { rooms: [{ id: 'g1', name: '小組', last_seq: 2, mine: [{ member: '~u:me', unread: 2 }], members: [{ key: '~u:me', member: '~u:me', label: '我', member_kind: 'human', mine: true }] }] }

test('#8529 分離模式還原對話視窗：視窗開好、說了 hello 都不算看過；那扇視窗得到焦點才標；換成整合也一樣', async () => {
  let hub
  const { page, core, ui, unread, told, focus } = await reopenWithUnread({ me: splitMe(), table: { open_chat: null, open_windows: [[FID, 'room:g1'], []], close_chats: null, close_panels: null, main_layout: null, relay_rooms: room, relay_room_read: { messages: [], last_seq: 2 }, relay_group: { confirms: [] } }, before: ({ hub: h }) => { hub = h } })
  const cmd = async (op, wait, id = FID) => { await page.emit('asn:cmd', { op, id }); await wait() }
  const rest = () => new Promise(r => setTimeout(r, 20))
  assert.deepEqual([unread(), told(), hub.rowOf('g1').unread], [3, 0, 2])
  await cmd('hello', rest)
  await cmd('hello', rest, 'room:g1')
  assert.deepEqual([unread(), told(), hub.rowOf('g1').unread], [3, 0, 2])
  await cmd('read', () => waitFor(() => hub.rowOf('g1').unread === 0, { timeout: 2000, what: '群組視窗得到焦點就標' }), 'room:g1')
  assert.equal(unread(), 3)
  await cmd('read', () => waitFor(() => unread() === 0, { timeout: 2000, what: '視窗得到焦點就標' }))
  core.friends.get(FID).unread = 2
  page.answer({ window_watched: true })
  await cmd('hello', () => waitFor(() => unread() === 0, { timeout: 2000, what: '說 hello 時視窗已經在最前面也標' }))
  core.friends.get(FID).unread = 2
  page.answer({ window_watched: false, close_chats: [FID], close_panels: [], main_layout: null })
  const { setMode } = await import('../../ui/pages/list/chat-open.mjs')
  await setMode('merged')
  assert.deepEqual([ui.mode, ui.active, unread()], ['merged', FID, 2], '從設定視窗換成整合：主視窗還沒到最前面')
  focus()
  await waitFor(() => unread() === 0, { timeout: 2000, what: '主視窗到最前面就標' })
  await setMode('split')
  core.readMarks = {}
  core.friends.get(FID).unread = 2
  await setMode('merged')
  assert.deepEqual([ui.active, unread()], [FID, 0], '主視窗已經在最前面：換過來當下就算看到')
})
