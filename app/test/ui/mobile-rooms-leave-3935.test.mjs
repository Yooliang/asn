import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ROOM_EMPTY_TEXT, ROOM_GONE_TEXT, reconcileRoomChat, roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'

const R = (id, name) => ({ id, name, mine: [], members: [] })
const ok = { loaded: true, err: false, signed: true }

test('退出其中一個群組後：lastChat 清掉，其他群組仍列得出', () => {
  const before = [R('g1', '測試群'), R('g2', 'Muse群'), R('g3', 'Asn')]
  assert.equal(reconcileRoomChat('room:g1', before, ok), 'room:g1', '還在群組裡不清')
  const after = before.filter(r => r.id !== 'g1')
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
