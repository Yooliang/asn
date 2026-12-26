import { test } from 'node:test'
import assert from 'node:assert/strict'
import { roomAttachErrorText } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { friendlyPhotoError } from '../../ui/lib/photo/photo.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const ROOM = { id: 'g1', name: '財務', members: [{ member: '~u:me', name: '我', human: true }], mine: [{ member: '~u:me', unread: 0 }], last_seq: 0 }
const FILE = { kind: 'file', name: 'a.pdf', data: 'QUJD' }

const hubFailing = async error => {
  const hub = createRoomHub({
    invoke: async cmd => {
      if (cmd === 'relay_rooms') return { rooms: [structuredClone(ROOM)] }
      if (cmd === 'relay_send_attachment') throw error
      return {}
    },
    groupApi: {}, selfNode: 'T', windowName: 'w',
  })
  await hub.refresh()
  assert.equal(await hub.postAttachment('g1', FILE, ''), false)
  return hub.st.note
}

test('群組附件傳不出去：後台與本機已經說明的原因照寫，不換成籠統的一句', async () => {
  for (const text of ['這台設備的照片空間滿了（保存 30 天後自動清掉），晚點再傳', '檔案內容跟副檔名對不上，已取消', '傳得太頻繁了，請稍後再試', '照片上傳失敗（HTTP 403）', '照片上傳失敗（HTTP 404）']) {
    assert.equal(await hubFailing(new Error(text)), text)
    assert.equal(await hubFailing(text), text)
  }
})

test('群組附件傳不出去：代碼、斷線、登入失效照群組發言的說法，不印代碼', () => {
  assert.equal(roomAttachErrorText(new Error('room_post HTTP 403 not_member')), '你已經不在這個群組裡，沒辦法發言。')
  assert.equal(roomAttachErrorText('room_post HTTP 500'), '群組暫時無法使用，晚點再試。')
  assert.equal(roomAttachErrorText('attach_init 連線失敗：dns'), '連不上 ASN，請檢查網路。')
  assert.equal(roomAttachErrorText(Object.assign(new Error('登入已失效'), { code: 'auth:signed_out' })), '要先登入，才能在群組發言。')
})

test('一對一附件傳到一半斷線：寫連不上，不把英文原因印出來', () => {
  for (const raw of ['照片上傳 連線失敗：error sending request（連線階段：tcp connect error）', 'attach_init 連線失敗：error sending request（逾時）']) {
    assert.equal(friendlyPhotoError(raw), '連不上 ASN，請檢查網路。')
    assert.equal(roomAttachErrorText(raw), '連不上 ASN，請檢查網路。')
  }
})
