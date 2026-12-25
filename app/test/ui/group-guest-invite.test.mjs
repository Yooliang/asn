import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneOpsSheet } from '../../ui/parts/phone-frame.mjs'
import { ActionBar, groupMenuItems, moreMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { INVITE_GUEST_WHY, INVITE_MENU_LABEL, groupErrorText, isGuestRoom } from '../../ui/lib/rooms/groups.mjs'
import { roomItems, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'

const human = (over = {}) => ({ key: '~u:me', member_kind: 'human', kind: 'owner', mine: true, role: 'member', name: '我', ...over })
const room = (over = {}) => ({ id: 'g1', name: '財務小組', is_host: false, mine: [{ member: '~u:me', unread: 0 }], members: [human(), { key: 'x:1', member_kind: 'human', mine: false, role: 'owner', name: '甲' }], ...over })
const friendOf = r => roomPseudoFriend(roomItems([r])[0])

test('受邀進群組的人才算客人：主持人、管理員、沒帶本人簽章的清單都不算', () => {
  assert.equal(isGuestRoom(room()), true)
  assert.equal(isGuestRoom(room({ is_host: true, members: [human({ role: 'owner' })] })), false)
  assert.equal(isGuestRoom(room({ members: [human({ role: 'owner' })] })), false, '清單沒帶本人身分時，主持人只剩角色可以認')
  assert.equal(isGuestRoom(room({ members: [human({ role: 'admin' })] })), false)
  assert.equal(isGuestRoom(room({ members: [human({ mine: false })] })), false)
  assert.equal(isGuestRoom(room({ members: undefined })), false)
  assert.equal(isGuestRoom(null), false)
})

test('客人的「邀請成員」變灰並寫原因，其他兩項照常；主持人三項都能按', () => {
  const guest = groupMenuItems(friendOf(room()))
  assert.deepEqual(guest.map(i => [i.key, i.ok !== false, i.reason ?? '']), [['invite', false, INVITE_GUEST_WHY], ['addai', true, ''], ['manage', true, '']])
  const host = groupMenuItems(friendOf(room({ is_host: true })))
  assert.deepEqual(host.map(i => i.ok !== false), [true, true, true])
  assert.deepEqual(moreMenuItems(friendOf(room())).map(i => [i.key, i.ok, i.reason]), [['invite', false, INVITE_GUEST_WHY], ['addai', true, ''], ['manage', true, '']])
})

test('電腦「群組」選單與手機「⋯」：客人按「邀請成員」不會送出，畫面看得到原因', async () => {
  const friend = friendOf(room())
  const desk = mountComponent(ActionBar, { friend, selfNode: 'M1', group: groupMenuItems(friend) })
  try {
    desk.document.querySelector('[data-slot=group]').click(); await desk.nextTick(); await desk.nextTick()
    const rows = [...desk.document.querySelectorAll('.ab-menu [role=menuitem]')]
    assert.equal(rows[0].getAttribute('aria-disabled'), 'true')
    assert.ok(rows[0].textContent.includes(INVITE_GUEST_WHY))
    rows[0].click(); await desk.nextTick()
    assert.deepEqual(desk.emitted('ops') ?? [], [])
    rows[2].click(); await desk.nextTick()
    assert.deepEqual(desk.emitted('ops'), [['manage']])
  } finally { desk.unmount() }

  const sheet = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view: narrowOpsView({ friend }) }))
  try {
    const rowOf = label => sheet.findAll('.m-ops-item').find(b => b.querySelector('.m-opt-t')?.textContent.trim() === label)
    assert.equal(rowOf(INVITE_MENU_LABEL).getAttribute('aria-disabled'), 'true')
    assert.ok(rowOf(INVITE_MENU_LABEL).textContent.includes(INVITE_GUEST_WHY))
    rowOf(INVITE_MENU_LABEL).click(); rowOf('成員與設定').click(); await sheet.nextTick()
    assert.deepEqual(sheet.emitted('pick').map(([e]) => e.key), ['manage'])
  } finally { sheet.unmount() }
})

test('主持人退不出群組時，原因講得出現在做得到的事', () => {
  const text = groupErrorText('group_leave HTTP 409 host_must_transfer')
  assert.match(text, /主持人/)
  assert.match(text, /移出群組/)
  assert.doesNotMatch(text, /封存/)
})
