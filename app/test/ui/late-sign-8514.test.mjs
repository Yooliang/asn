import test from 'node:test'
import assert from 'node:assert/strict'
import { planRestore, snapshotSession } from '../../ui/lib/chat/session.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomPseudoFriend, ROOM_LOAD_FAIL_TEXT, ROOMS_NEED_LOGIN_TEXT } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { roomsNoteText } from '../../ui/lib/account/relogin-bar.mjs'
import { goneText, holdRoom } from '../../ui/lib/chat/gone-text.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const FRIEND = { id: 'n1/p_a', partnerId: 'p_a' }, ROOM = { id: 'g1', name: '專案', last_seq: 1, members: [], mine: [] }
const saved = snapshotSession({ tabs: [FRIEND.id, 'room:g1'], active: 'room:g1', windows: ['room:g1'] }, id => (id === FRIEND.id ? FRIEND : null))

async function opened(answer) {
  const w = { answer }
  const hub = createRoomHub({ invoke: async () => null, groupApi: {}, selfNode: 'n1', windowName: 'w', roomApi: { rooms: async () => w.answer } })
  const plan = () => planRestore(saved, { friends: [FRIEND], rooms: hub.rows().map(roomPseudoFriend), rosterLoaded: true, roomsLoaded: hub.st.loaded, roomsErr: hub.st.err, roomsLate: hub.st.late, roomsSigned: hub.st.signed })
  await hub.refresh()
  return { hub, plan, next: async a => { w.answer = a; await hub.refresh() } }
}

test('#8514 開機時登入憑證暫時換不到：先不還原，換到了群組分頁照樣回來', async () => {
  const w = await opened({ rooms: [], signed: false, reason: 'refresh_failed' })
  assert.equal(w.plan(), null)
  await w.next({ rooms: [ROOM], signed: true })
  const r = w.plan()
  assert.deepEqual([r.tabs, r.active, r.windows, r.dropped], [[FRIEND.id, 'room:g1'], 'room:g1', ['room:g1'], 0])
})

test('#8514 登入真的不在了：夥伴分頁照樣還原，看不到的群組留在分頁裡，不從存檔拿掉', async () => {
  for (const reason of ['not_signed_in', 'login_expired', 'read_failed', 'no_config', undefined]) {
    const r = (await opened({ rooms: [], signed: false, reason })).plan()
    assert.deepEqual([r.tabs, r.active, r.windows], [[FRIEND.id, 'room:g1'], FRIEND.id, ['room:g1']], String(reason))
    assert.deepEqual(snapshotSession(r, () => null).tabs.map(t => t.id), [FRIEND.id, 'room:g1'])
  }
  const gone = (await opened({ rooms: [], signed: true })).plan()
  assert.deepEqual([gone.tabs, gone.dropped > 0], [[FRIEND.id], true], '讀得到清單、真的退出的群組照樣不還原')
})

test('#8514 憑證暫時換不到時寫群組暫時讀不到，不叫人重新登入；登入真的不在了才寫', async () => {
  const w = await opened({ rooms: [], signed: false, reason: 'refresh_failed' })
  assert.equal(roomsNoteText(w.hub.st), ROOM_LOAD_FAIL_TEXT)
  await w.next({ rooms: [ROOM], signed: true })
  assert.equal(roomsNoteText(w.hub.st), '')
  await w.next({ rooms: [], signed: false, reason: 'login_expired' })
  assert.equal(roomsNoteText(w.hub.st), ROOMS_NEED_LOGIN_TEXT)
})

test('#8514 主畫面把這個狀態接上：還原、重試還原、分開的群組視窗', () => {
  const list = jsSource('ui/pages/list/list.js'), core = jsSource('ui/pages/list/core-roster.mjs')
  assert.match(list, /planRestore\([^\n]*roomsLate: hub\.st\.late, roomsSigned: hub\.st\.signed/)
  assert.match(list, /watch\(\(\) => \[hub\.st\.loaded, hub\.st\.err, hub\.st\.late\], go\)/)
  assert.match(core, /roomsRead: hub\.st\.loaded && !hub\.st\.late, roomsFail: hub\.st\.err \|\| hub\.st\.late/)
  const now = holdRoom('room:g1', { roomsRead: false, friends: [] }, { friends: [{ id: 'room:g1' }] })
  assert.deepEqual(now.friends.map(f => f.id), ['room:g1'], '本來開著的群組視窗留著')
  assert.equal(goneText('room:g1', true, true, false, true), ROOM_LOAD_FAIL_TEXT, '不說已經不在群組')
})
