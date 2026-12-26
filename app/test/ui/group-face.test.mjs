import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { autoAvatarDataUrl, avatarSrc, partnerAvatarKey } from '../../ui/lib/avatar/avatar.mjs'
import { roomItems, roomLog, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { memberFace } from '../../ui/lib/rooms/groups.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const PID = 'p_0123456789abcdef0123'
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const friendOne = { id: `H/${PID}`, node: 'H', agent: '財務', partnerId: PID, onRoster: true }

const room = { id: 'g1', name: '對帳', members: [
  { key: '~u:me', label: '我', member_kind: 'human' },
  { key: 'H~財務', label: '財務', member_kind: 'ai', kind: 'window', engine: 'claude', online: true, partner_id: PID },
  { key: 'x:r2bbbbbb', label: '報表', member_kind: 'ai', engine: 'codex', online: true },
] }
const log = roomLog([
  { seq: 1, from: 'H~財務', relation: 'mine_ai', from_kind: 'ai', from_label: '財務', body: '收到', at: '2026-12-25T04:00:00Z' },
  { seq: 2, from: 'x:r2bbbbbb', relation: 'other', from_kind: 'ai', from_label: '報表', body: '好', at: '2026-12-25T04:01:00Z' },
], ['~u:me'], room.members)

async function faces(avatars) {
  const m = mountComponent(ChatPane, { friend: roomPseudoFriend(roomItems([room])[0]), log, noBar: true, active: true, ...(avatars ? { avatars } : {}) })
  try {
    await m.nextTick()
    return [...m.container.querySelectorAll('.m-av-spk img')].map(e => e.getAttribute('src'))
  } finally { m.unmount() }
}

test('群組裡夥伴的大頭貼和名單是同一張', async () => {
  const [mine, other] = await faces()
  assert.equal(mine, avatarSrc(friendOne, { avatars: {} }))
  assert.equal(other, autoAvatarDataUrl('x:r2bbbbbb'), '別人的夥伴照舊用對外代號')
})

test('夥伴自己換過大頭貼，群組裡也換', async () => {
  const [mine] = await faces({ [partnerAvatarKey(PID)]: PNG, H: 'data:image/png;base64,AAAA' })
  assert.equal(mine, PNG)
})

test('沒有夥伴代號、真人、外部代號不套名單的大頭貼', () => {
  assert.deepEqual(memberFace('H~財務', PID), { id: `H/${PID}`, node: 'H', partnerId: PID, onRoster: true })
  for (const [key, pid] of [['H~財務', undefined], ['H~財務', '財務'], ['~u:me', PID], ['x:r2bbbbbb', PID], ['H', PID], [null, PID]]) assert.equal(memberFace(key, pid), null)
})
