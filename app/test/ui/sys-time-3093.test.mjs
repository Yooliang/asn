// #3093 對話裡的系統小字前面帶時間：格式跟訊息泡泡一致；沒有時間只顯示字；LINE 的日期膠囊把有時間的小字算進去。
// 真的掛載 ChatPane（happy-dom），輸入列用產生記錄的同一支（barRecordEntry、chatNoteEntry、roomLog）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { lineRows } from '../../ui/lib/chat/line-chat.mjs'

// chatpane.mjs 在載入當下就解構全域 Vue（做法同 test/helpers/saved-loc-pane.mjs）
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { barRecordEntry } = await import('../../ui/lib/status/bar-status.mjs')
const { chatNoteEntry } = await import('../../ui/lib/chat/chat-note.mjs')
const { roomLog } = await import('../../ui/lib/mobile/mobile-rooms.mjs')
probe.unmount()

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime()
const OLD = at(2020, 3, 4, 15, 5)
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const log = () => [
  barRecordEntry({ nudge: true, mine: true, text: '你已傳送震動。', t: OLD }),
  chatNoteEntry({ kind: 'sys:handover_ok', nick: '甲', rid: 'r1', t: OLD + 60000 }),
  barRecordEntry({ text: '沒有時間' }),
  barRecordEntry({ text: '時間是零', t: 0 }),
  ...roomLog([
    { seq: 1, at: new Date(OLD + 120000).toISOString(), body: '群組提示', from_kind: 'system' },
    { seq: 2, at: '', body: '解不出時間的群組提示', from_kind: 'system' },
  ], [], []),
]
const shown = skin => {
  const m = mountComponent(ChatPane, { friend, log: log(), skin, noBar: true })
  const out = { sys: m.findAll('.msgs .sys').map(e => e.textContent), order: m.findAll('.msgs .sys, .msgs .l-day').map(e => e.className.split(' ')[0]) }
  m.unmount()
  return out
}

test('#3093 預設與現代外觀：小字前面是時:分，跟泡泡一樣；沒有 t、t 為 0 只顯示字', () => {
  for (const skin of ['aero', 'modern']) {
    assert.deepEqual(shown(skin).sys, ['15:05　你已傳送震動。', '15:06　甲 已換班，新視窗接手了。', '沒有時間', '時間是零', '15:07　群組提示', '解不出時間的群組提示'], skin)
  }
})

test('#3093 LINE 外觀：小字前面是上午／下午的時間，日期膠囊落在該日第一列上面、只出一次', () => {
  const r = shown('line')
  assert.deepEqual(r.sys, ['下午 3:05　你已傳送震動。', '下午 3:06　甲 已換班，新視窗接手了。', '沒有時間', '時間是零', '下午 3:07　群組提示', '解不出時間的群組提示'])
  assert.deepEqual(r.order, ['l-day', 'sys', 'sys', 'sys', 'sys', 'sys', 'sys'])
})

test('#3093 lineRows：小字算進換日；同一天的訊息不再出第二次膠囊；沒有時間的小字不動日期', () => {
  const now = at(2026, 11, 14, 12, 0)
  const rows = lineRows([
    { k: 'sys', text: 'a', t: at(2026, 11, 10, 9, 0) },
    { k: 'them', t: at(2026, 11, 10, 9, 1) },
    { k: 'sys', text: 'b' },
    { k: 'sys', text: 'c', t: 0 },
    { k: 'them', t: at(2026, 11, 10, 9, 2) },
    { k: 'sys', text: 'd', t: at(2026, 11, 13, 9, 0) },
    { k: 'me', t: at(2026, 11, 13, 9, 1) },
    { k: 'sys', text: 'e', t: at(2026, 11, 14, 9, 0) },
  ], { now })
  assert.deepEqual(rows.map(r => r.pill ?? null), ['2026/11/10（二）', '', null, null, '', '昨天', '', ''])
  assert.equal(rows[4].cont, false, '小字照舊打斷連續訊息')
})
