// asn#3003：紅點亮著、名單上找不到是誰。封存不會清未讀，而左側頁籤、「夥伴」分頁與系統匣把已封存的也算進去，
// 那一列卻收在預設收合的「已封存」裡。已封存的未讀一律不算進紅點；列上的數字照留（展開看得到），已讀位置不動。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'
import { chatListRows, chatRowsUnread } from '../../ui/lib/roster/recent.mjs'
import { totalUnread } from '../../ui/lib/settings/prefs.mjs'
import { activeFriends, archivedFriends } from '../../ui/lib/partner/archive.mjs'
import { memStore } from '../helpers.mjs'

const OLD = 'p_00000000000000000a01', NOW = 'p_00000000000000000a02'

// 紅點的所有來源：左側頁籤（設備／廠商／活躍度三種分法）、「對話」清單的加總（「夥伴」分頁紅點的另一半）、系統匣
const dots = friends => ({
  ...Object.fromEntries(['device', 'engine', 'status'].map(dim => [dim, pageTabs(friends, dim, { selfNode: 'ME' }).all.reduce((n, t) => n + t.unread, 0)])),
  chats: chatRowsUnread(chatListRows({ friends: activeFriends(friends), rooms: [] })),
  tray: totalUnread(friends),
})
const all = n => ({ device: n, engine: n, status: n, chats: n, tray: n })

test('收到信之後才封存：未讀還在那一列上，但每一處紅點都不亮；取消封存就回來', async () => {
  let archived = false
  const list = async () => ({ members: [{ id: 'W', name: '工作機', archived_keys: archived ? [OLD] : [], agents: [
    { name: '上一代', partner_id: OLD, status: 'idle', engine: 'claude', archived },
    { name: '現任', partner_id: NOW, status: 'idle', engine: 'claude' },
  ] }] })
  const mails = [{ id: '00000000-0000-0000-0000-000000000001', from_node: 'W', from_agent: '上一代', from_partner_id: OLD, to_agent: 'ME-ASN', body: '交接好了', created_at: new Date().toISOString() }]
  const core = new AsnCore({ transport: { list, inbox: async () => ({ messages: mails.splice(0) }), ack: async () => {} }, store: memStore(), selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
  await core.start()
  try {
    assert.deepEqual(dots(core.snapshot().friends), all(1), '封存前：每一處都算得到這封')

    archived = true
    await core.refreshRoster()
    const after = core.snapshot().friends
    assert.deepEqual(archivedFriends(after).map(f => [f.agent, f.unread]), [['上一代', 1]], '那一列的數字還在，沒有被當成讀過')
    assert.deepEqual(dots(after), all(0), '封存後：沒有任何一處紅點是它撐著的')

    archived = false
    await core.refreshRoster()
    assert.deepEqual(dots(core.snapshot().friends), all(1), '取消封存：紅點跟著那一列一起回來')
  } finally {
    await core.stop()
  }
})
