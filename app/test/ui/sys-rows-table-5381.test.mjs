// #5381 對話裡自己建的系統小字列都經訊息表（位置 B）：後台小字、群組系統信、群組點名提示。
// 還原驗證：room-hub 改回直接建系統小字列 → 守門紅；從訊息表拿掉任一列 → 對應測試紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { chatNoteEntry, CHAT_NOTE_TEXT } from '../../ui/lib/chat/chat-note.mjs'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { unmatchedNote } from '../../ui/lib/rooms/room-hub.mjs'
import { messageText } from '../../ui/lib/notice/notify.mjs'
import { tableRecordRow } from '../../ui/lib/notice/notify-sinks.mjs'
import { UI, walk, scanRecordRows } from '../helpers/notify-guard-scan.mjs'

const T = 1_700_000_000_000
const SIX = ['chat_note_event', 'chat_note_ask', 'chat_note_unknown', 'room_system', 'room_unmatched_one', 'room_unmatched_many']

test('訊息表有六列，位置只有 B', () => {
  for (const key of SIX) {
    const row = MESSAGES.find(r => r.key === key)
    assert.ok(row, `${key} 要在訊息表`)
    assert.deepEqual(row.place, ['B'], key)
  }
})

test('一般代碼：夥伴名接句子，帶事件標記，欄位只有五個', () => {
  const e = chatNoteEntry({ kind: 'sys:handover_ok', body: '給舊版看的字', nick: '小甲', rid: 'r1', t: T })
  assert.deepEqual(e, { k: 'sys', rid: 'r1', text: '小甲 已換班，新視窗接手了。', t: T, event: true })
  const f = chatNoteEntry({ kind: 'sys:fail_busy', body: '', nick: '小甲', rid: 'r2', t: T })
  assert.equal(f.text, `小甲${CHAT_NOTE_TEXT.fail_busy}`)
  assert.equal(f.event, true)
})

test('詢問框代碼：整句不接夥伴名，沒有事件標記', () => {
  const e = chatNoteEntry({ kind: 'sys:ask_allowed', body: 'x', nick: '小甲', rid: 'r3', t: T })
  assert.deepEqual(e, { k: 'sys', rid: 'r3', text: CHAT_NOTE_TEXT.ask_allowed, t: T })
  assert.equal(Object.hasOwn(e, 'event'), false)
})

test('不認得的代碼：照後台內文；新的失敗類帶事件標記，其他不帶；沒有內文是空字串', () => {
  assert.deepEqual(chatNoteEntry({ kind: 'sys:future_code', body: '後台新句子', nick: '小甲', rid: 'r4', t: T }), { k: 'sys', rid: 'r4', text: '後台新句子', t: T })
  assert.deepEqual(chatNoteEntry({ kind: 'sys:fail_newer', body: '新的失敗', nick: '小甲', rid: 'r5', t: T }), { k: 'sys', rid: 'r5', text: '新的失敗', t: T, event: true })
  assert.equal(chatNoteEntry({ kind: 'sys:zzz', nick: '小甲', rid: 'r6', t: T }).text, '')
})

test('群組系統信：附件提示接在後面、隱藏標記去掉，欄位與序號不變', () => {
  const at = '2026-12-19T01:02:03Z'
  const log = roomLog([
    { seq: 7, from_kind: 'system', at, body: '小甲 加入了群組' },
    { seq: 8, relation: 'system', at, body: '', attachments: [{ name: 'a.png' }] },
  ], [], [])
  assert.deepEqual(log[0], { k: 'sys', text: '小甲 加入了群組', t: Date.parse(at), id: 'room-7', seq: 7 })
  assert.equal(log[1].text, '（附件：a.png，請用電腦版查看）')
  assert.equal(log[1].seq, 8)
})

test('群組點名對不到人：一人與多人的句子逐字不變', () => {
  assert.deepEqual(unmatchedNote({ unmatched: ['小甲'] }), { many: false, names: '小甲' })
  assert.equal(messageText('room_unmatched_one', { names: '小甲' }), '小甲 不在這個群組，這則沒有點到他。')
  const many = unmatchedNote({ unmatched: ['甲', ' 乙 ', '', 3] })
  assert.deepEqual(many, { many: true, names: '甲、乙' })
  assert.equal(messageText('room_unmatched_many', { names: many.names }), '甲、乙 不在這個群組，這則沒有點到他們。')
  for (const r of [null, {}, { unmatched: [] }, { unmatched: 'x' }, { unmatched: ['', '  '] }]) assert.equal(unmatchedNote(r), null)
  assert.deepEqual(tableRecordRow('room_unmatched_many', { names: many.names }, { t: T, id: `unmatched-${T}` }), { k: 'sys', id: `unmatched-${T}`, text: '甲、乙 不在這個群組，這則沒有點到他們。', t: T })
})

test('守門：app/ui 只剩底部條那一處直接建系統小字列', () => {
  assert.deepEqual(scanRecordRows(walk(UI)), [])
  const three = ['lib/chat/chat-note.mjs', 'lib/mobile/mobile-rooms.mjs', 'lib/rooms/room-hub.mjs'].map(f => path.join(UI, f))
  assert.deepEqual(scanRecordRows(three), [])
  assert.equal(scanRecordRows([three[2]], () => "out.push({ k: 'sys', text })").length, 1)
})
