// #3935：手機退出一個群組後，對話分頁卡在「目前不在任何群組」，冷啟動也一樣。
// 根因是 lastChat 還指著已退出的群組；清單成功載入後要對帳清掉，其他群組仍列得出。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ROOM_EMPTY_TEXT, ROOM_GONE_TEXT, reconcileRoomChat, roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'

const R = (id, name) => ({ id, name, mine: [], members: [] })
const ok = { loaded: true, err: false, signed: true }

test('退出其中一個群組後：lastChat 清掉，其他群組仍列得出', () => {
  const before = [R('g1', '測試群'), R('g2', 'Muse群'), R('g3', 'Asn')]
  assert.equal(reconcileRoomChat('room:g1', before, ok), 'room:g1', '還在群組裡不清')
  const after = before.filter(r => r.id !== 'g1')   // 退出 g1 後後台回的清單
  assert.equal(reconcileRoomChat('room:g1', after, ok), '', '已退出的群組不再佔著對話分頁')
  assert.deepEqual(roomItems(after).map(r => r.name).sort(), ['Asn', 'Muse群'], '其他群組照常列出')
  assert.equal(reconcileRoomChat('room:g2', after, ok), 'room:g2')
})

test('清單還沒載入、讀不到、或只有部分清單（登入失效）時不清，免得誤清', () => {
  const after = [R('g2', 'Muse群')]
  assert.equal(reconcileRoomChat('room:g1', after, { loaded: false }), 'room:g1')
  assert.equal(reconcileRoomChat('room:g1', after, { loaded: true, err: true }), 'room:g1')
  assert.equal(reconcileRoomChat('room:g1', after, { loaded: true, signed: false }), 'room:g1', '部分清單沒列到不代表已退出')
  assert.equal(reconcileRoomChat('node/夥伴', [], ok), 'node/夥伴', '一對一對話不受影響')
  assert.equal(reconcileRoomChat('', [], ok), '')
})

test('顯示文字分清楚：還有其他群組時不說「目前不在任何群組」', () => {
  assert.notEqual(ROOM_GONE_TEXT, ROOM_EMPTY_TEXT)
  assert.match(ROOM_GONE_TEXT, /不在這個群組/)
})

test('手機對話分頁有接上對帳（拿掉接線要紅）', () => {
  const src = readFileSync(new URL('../../ui/pages/m/use-chats.mjs', import.meta.url), 'utf8')
  assert.match(src, /reconcileRoomChat\(lastChat\.value, rooms\.value/)
  assert.match(src, /rooms\.value\.length \? ROOM_GONE_TEXT : ROOM_EMPTY_TEXT/)
})
