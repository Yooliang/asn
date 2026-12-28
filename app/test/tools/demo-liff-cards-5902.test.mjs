import test from 'node:test'
import assert from 'node:assert/strict'
import { SCREENS } from '../../../site_demo/lib/screens.mjs'
import { roomCardRows, withCardNotes } from '../../ui/lib/rooms/room-cards.mjs'
import { mentionTargets } from '../../ui/lib/chat/mention.mjs'

test('#5902 示範站 LINE 對話情境帶真格式 my_cards：可用額度對得上成員、詢問剩 0 標沒額度，@ 名單列張數變灰', () => {
  const states = SCREENS.find(s => s.id === 'liff').states
  const want = { room: 2, card: 2, nocard: 0 }
  for (const [id, exec] of Object.entries(want)) {
    const patch = states.find(s => s.id === id).patch
    const members = patch.relay_rooms.rooms[0].members
    const rows = roomCardRows(patch.relay_room_read.my_cards, members)
    assert.deepEqual(rows.map(r => [r.label, r.ask, r.exec, r.out, r.owner]), [['助理 · 阿明的 AI', 0, exec, true, '阿明']], id)
    assert.deepEqual(withCardNotes(mentionTargets(members), rows).map(t => [t.label, t.cards ?? '', t.off === true]), [['阿明', '', false], ['助理 · 阿明的 AI', '沒額度', true]], id)
  }
})
