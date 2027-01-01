import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { totalUnreadWithRooms } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { totalUnread, unreadTitle } from '../../ui/lib/settings/prefs.mjs'

test('#7558 網頁版分頁標題的未讀數：夥伴加群組', () => {
  const rooms = [{ id: 'g0123456789ab', name: '官網改版', members: [], mine: [{ member: '~u:P', unread: 3 }] }, { id: 'g0123456789ac', name: '讀完的', members: [], mine: [{ member: '~u:P', unread: 0 }] }]
  assert.equal(unreadTitle('ASN', totalUnreadWithRooms(totalUnread([]), rooms)), '(3) ASN')
  assert.equal(unreadTitle('ASN', totalUnreadWithRooms(totalUnread([{ id: 'a', unread: 2 }]), rooms)), '(5) ASN')
  assert.equal(unreadTitle('ASN', totalUnreadWithRooms(0, [])), 'ASN')
})

test('#7558 接線：沒有系統匣的殼把群組算進去，有系統匣的照舊只算夥伴', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes('caps.tray ? totalUnread(friends.value) : totalUnreadWithRooms(totalUnread(friends.value), hub.st.rooms)'))
})
