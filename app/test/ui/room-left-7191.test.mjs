import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRoomLeftWatch } from '../../ui/lib/rooms/room-left.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { messageText } from '../../ui/lib/notice/notify.mjs'

const room = id => ({ id, name: `群${id}`, last_seq: 1, members: [], mine: [] })
const left = (id, name = `群${id}`) => ({ id, name, left_at: '2026-12-24T14:00:00Z' })

async function world(first) {
  let answer = first, broken = false
  const said = []
  const closed = []
  const watch = createRoomLeftWatch({ gone: x => { closed.push(x.id); if (!x.here) said.push(x.name) } })
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return answer
    if (cmd === 'relay_group' && args.action === 'group_leave' && broken) throw new Error('host_must_transfer')
    return { ok: true }
  }
  const api = watch.api(createGroupApi(invoke))
  const hub = createRoomHub({ invoke, groupApi: api, selfNode: 'T', windowName: 'w', onRooms: r => watch.note(r) })
  await hub.refresh()
  return { said, closed, api, refresh: r => { answer = r; return hub.refresh() }, breakLeave: v => { broken = v } }
}

test('#7191 被移出群組（或在另一台退出）：說一次是哪個群組，之後不重複', async () => {
  const w = await world({ rooms: [room('a'), room('b')], left_rooms: [] })
  await w.refresh({ rooms: [room('b')], left_rooms: [left('a', '離開時的名字')] })
  await w.refresh({ rooms: [room('b')], left_rooms: [left('a', '離開時的名字')] })
  assert.deepEqual(w.said, ['離開時的名字'])
  await w.refresh({ rooms: [room('a'), room('b')], left_rooms: [] })
  await w.refresh({ rooms: [room('b')], left_rooms: [left('a')] })
  assert.deepEqual(w.said, ['離開時的名字', '群a'], '再加入又被移出，再說一次')
})

test('#7191 這台自己按退出的不說；退出失敗、之後才被移出的照說', async () => {
  const w = await world({ rooms: [room('a'), room('b')], left_rooms: [] })
  await w.api.leave('a')
  await w.refresh({ rooms: [room('b')], left_rooms: [left('a')] })
  assert.deepEqual([w.said, w.closed], [[], ['a']], '不說，但分頁照關')
  w.breakLeave(true)
  await assert.rejects(w.api.leave('b'), /host_must_transfer/)
  await w.refresh({ rooms: [], left_rooms: [left('b'), left('a')] })
  assert.deepEqual(w.said, ['群b'])
})

test('#7191 剛打開程式不補講以前離開過的；登入失效、舊後台沒有回離開清單，都不亂講', async () => {
  const w = await world({ rooms: [room('b')], left_rooms: [left('a')] })
  assert.deepEqual(w.said, [])
  await w.refresh({ rooms: [], signed: false })
  await w.refresh({ rooms: [room('b')], left_rooms: [left('a')] })
  await w.refresh({ rooms: [] })
  assert.deepEqual(w.said, [])
})

test('#7191 名單頁真的接上：群組列表每次更新都看、退出走同一份；文字寫出群組名', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  const block = src.match(/createRoomLeftWatch\(\{[\s\S]*?\n\}\)/)?.[0] ?? ''
  assert.match(block, /Object\.assign\(ui, closeChatTab\(ui, roomChatId\(id\)\)\)/, '開著的分頁要一起關，不然右邊是空白')
  assert.match(block, /if \(!here\) notify\('room_left', \{ room: name \}\)/)
  assert.match(src, /export const groupApi = roomLeft\.api\(createGroupApi\(invoke\)\)/)
  assert.match(src, /onRooms: r => \{[^}]*roomLeft\.note\(r\)/)
  assert.equal(messageText('room_left', { room: '小組' }), '你已經不在群組「小組」了')
})
