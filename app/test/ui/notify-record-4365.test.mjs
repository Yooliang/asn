import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { MESSAGES, D_THRESHOLDS } from '../../ui/lib/notice/message-table.mjs'
import { messageText, enterD } from '../../ui/lib/notice/notify.mjs'
import { memStore } from '../helpers.mjs'
import { fid, PID, U, withCodes } from '../fake-relay.mjs'

const A = fid('W', 'W-甲')
const members = () => ({ members: [withCodes({ id: 'W', name: '辦公室', agents: [{ name: 'W-甲', status: 'idle', cwd_label: 'x' }], offline_agents: [], archived_keys: [] })] })
const mk = transport => new AsnCore({ transport: { list: async () => members(), inbox: async () => ({ messages: [] }), ack: async () => {}, ...transport }, store: memStore(), selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9, now: () => 5000, log: () => {} })

const B_ROWS = [
  ['mail_unshown', {}, '有一封信無法顯示，已跳過（詳見記錄）'],
  ['mail_orphan', { peer: '不明寄件人' }, '「不明寄件人」寄來的信對不到任何夥伴，先收在這裡'],
  ['mail_unaddressed', { peer: '小文' }, '小文 寄來的信沒有指定收件人'],
  ['command_reply', { text: '已經重開了' }, '已經重開了'],
  ['send_failed', { text: '檔案太大了' }, '沒有傳出去：檔案太大了'],
  ['attach_lack', { text: '附件沒附上' }, '附件沒附上'],
  ['send_lost', { text: '傳得太頻繁了，請稍後再試。' }, '訊息沒有送到：傳得太頻繁了，請稍後再試。'],
  ['nudge_in', { peer: '小文' }, '小文 傳送了一個震動。'],
  ['nudge_out', {}, '你已傳送震動。'],
  ['chat_note_event', { peer: '小甲', text: ' 已換班，新視窗接手了。' }, '小甲 已換班，新視窗接手了。'],
  ['chat_note_ask', { text: '已允許' }, '已允許'],
  ['model_missed', { text: '這次用別的' }, '這次用別的'],
  ['chat_note_unknown', { text: '後台新句子' }, '後台新句子'],
  ['room_system', { text: '小甲 加入了群組' }, '小甲 加入了群組'],
  ['room_unmatched_one', { names: '小甲' }, '小甲 不在這個群組，這則沒有點到他。'],
  ['room_unmatched_many', { names: '小甲、小乙' }, '小甲、小乙 不在這個群組，這則沒有點到他們。'],
  ['room_mention_over', { names: 'p09（甲）' }, '一則最多點名 8 位，p09（甲） 沒有點到。請再傳一則點他們。'],
  ['room_out_of_cards', { names: 'p01（甲）' }, 'p01（甲） 沒有收到這則，你的額度不夠了。請主人補，補好再傳一次。'],
]

test('#4365 對話尾端記錄行的列：位置只在訊息串、字和搬之前一樣、不進通知分頁', () => {
  assert.deepEqual(MESSAGES.filter(r => r.place.includes('B')).map(r => r.key).sort(), B_ROWS.map(r => r[0]).sort())
  for (const [key, slots, text] of B_ROWS) {
    const row = MESSAGES.find(r => r.key === key)
    assert.deepEqual(row.place, ['B'], key)
    assert.equal(enterD(row, D_THRESHOLDS), false, key)
    assert.equal(messageText(key, slots), text, key)
  }
})

test('#4365 取表上文字：鍵不在表裡或填空不對回空字串並寫記錄', () => {
  const logs = []
  assert.equal(messageText('no_such', {}, (...a) => logs.push(a.join(' '))), '')
  assert.equal(messageText('nudge_in', {}, (...a) => logs.push(a.join(' '))), '')
  assert.equal(logs.length, 2)
})

test('#4365 寄不出去與送出震動：記錄行寫進那位夥伴的對話尾端', async () => {
  let fail = true
  const core = mk({ send: async () => { if (fail) throw new Error('HTTP 429'); return { id: U(9) } } })
  await core.start()
  assert.equal((await core.nudge(A)).ok, false)
  assert.deepStrictEqual(core.logOf(A), [{ k: 'sys', text: '訊息沒有送到：傳得太頻繁了，請稍後再試。', t: 5000 }])
  fail = false
  assert.equal((await core.nudge(A)).ok, true)
  assert.deepStrictEqual(core.logOf(A).at(-1), { k: 'sys', nudge: true, mine: true, rid: U(9), text: '你已傳送震動。', t: 5000 })
  await core.stop()
})

test('#4365 一封信一再處理失敗、放棄時，在寄件夥伴的對話留一行', async () => {
  let acked = false
  const bad = { id: U(1), to_agent: 'ME-ASN', from_node: 'W', from_agent: 'W-甲', from_partner_id: PID('W', 'W-甲'), body: '壞信', created_at: '2026-12-16T00:00:00Z', get attachments() { throw new Error('壞附件') } }
  const core = mk({ inbox: async () => ({ messages: acked ? [] : [bad] }), ack: async () => { acked = true } })
  await core.start()
  for (let i = 0; i < 4; i++) await core.pull('test')
  assert.deepStrictEqual(core.logOf(A), [{ k: 'sys', text: '有一封信無法顯示，已跳過（詳見記錄）', t: 5000 }])
  await core.stop()
})
