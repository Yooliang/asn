// 群組頂端「N 人離線」（#1460）：人數與名單的純函式
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { offlineNames, offlineView } from '../../ui/lib/rooms/group-offline.mjs'
import { MEMBER_NOT_FRIEND, memberFriendId, memberPartners } from '../../ui/lib/rooms/groups.mjs'
const labels = list => list.map(n => n.label)
import { roomItems, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { friendId } from '../../ui/lib/partner-id.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

const me = { key: '~u:me', name: '我', member_kind: 'human', kind: 'owner', mine: true }
const ai = (key, name, online, extra = {}) => ({ key, name, member_kind: 'ai', kind: 'window', mine: true, engine: 'claude', online, ...extra })

test('全員在線：不顯示', () => {
  const names = offlineNames([me, ai('H~財務', '財務', true), { key: 'x:r1aaaaaa', name: '擁有者', member_kind: 'human', kind: 'human', mine: false }])
  assert.deepEqual(names, [])
  assert.equal(offlineView(names), null)
})

test('部分離線：人數與名單正確；自己本人與沒有狀態的真人不算，自己名下離線的 AI 要算', () => {
  const names = offlineNames([me, ai('H~財務', '財務', true), ai('H~審稿', '審稿', false), ai('x:r2bbbbbb', '報表', false, { mine: false, kind: 'ai' }), { key: 'x:r1aaaaaa', name: '擁有者', member_kind: 'human', kind: 'human', mine: false }])
  assert.deepEqual(labels(names), ['審稿', '報表'])
  assert.deepEqual(names.map(n => n.key), ['H~審稿', 'x:r2bbbbbb'], '帶出成員鍵，點了跳一對一（#1515）')
  const v = offlineView(names)
  assert.equal(v.label, '2 人離線')
  assert.deepEqual(v.names, ['審稿', '報表'])
  assert.deepEqual(v.items, [{ key: 'H~審稿', label: '審稿' }, { key: 'x:r2bbbbbb', label: '報表' }])
  assert.match(v.aria, /2 人離線/)
})

test('同名的離線成員第二位起加（2）；名字不外洩內部代號', () => {
  const names = offlineNames([ai('H~a', '審稿', false), ai('H~b', '審稿', false), ai('x:abcdef123456', 'x:abcdef123456', false)])
  assert.equal(names[0].label, '審稿')
  assert.equal(names[1].label, '審稿（2）')
  assert.ok(!labels(names).join('').includes('x:abcdef'))
})

test('舊後台沒有 online 欄位：當在線，不算離線', () => {
  assert.deepEqual(offlineNames([{ key: 'H~a', name: 'a', member_kind: 'ai', kind: 'window' }]), [])
})

test('讀不到成員：不顯示、不報錯', () => {
  for (const bad of [undefined, null, 'x', 42, {}, [null, 1, 'a', {}], [{ key: 5 }]]) {
    assert.deepEqual(offlineNames(bad), [])
  }
  assert.equal(offlineView(undefined), null)
  assert.equal(offlineView(null), null)
  assert.equal(offlineView([]), null)
  assert.equal(offlineView([1, '', null]), null)
})

test('群組名單列與群組偽夥伴把離線名單帶到畫面（電腦與手機同一份）', () => {
  const rows = roomItems([{ id: 'g1', name: '群', members: [me, ai('H~審稿', '審稿', false)], mine: [] }])
  assert.deepEqual(rows[0].offline, [{ key: 'H~審稿', label: '審稿' }])
  assert.deepEqual(roomPseudoFriend(rows[0]).offline, [{ key: 'H~審稿', label: '審稿' }])
  assert.deepEqual(roomPseudoFriend({ chatId: 'c', name: 'g', count: 0 }).offline, [])
})

test('舊格式（只有名字的陣列）照樣顯示，只是列沒有 key 不能點', () => {
  const v = offlineView(['審稿'])
  assert.deepEqual(v.items, [{ key: '', label: '審稿' }])
  assert.equal(v.label, '1 人離線')
})

// 後台現在送的群組成員（relay.room_members_view）：自己名下的視窗成員帶夥伴代號（partner_id），真人與別人名下的 AI（x:）沒有
const myAi = (key, name, partnerId, extra = {}) => ({ key, name, role: 'member', kind: 'window', node_role: 'member', joined_via: 'invite', member_kind: 'ai', owner_name: '擁有者', label: `${name}（擁有者）`, display_label: name, allow_others: true, mine: true, engine: 'claude', online: true, ...(partnerId ? { partner_id: partnerId } : {}), ...extra })
// 夥伴名單那一邊：名單的視窗列（後台 list 的回應）經 withCodes 補代號，對話鍵由名單的代號組（friendId），跟群組成員資料是兩條來源
const rosterIds = nodeId => withCodes({ id: nodeId, agents: [{ name: '審稿' }, { name: '財務' }] }).agents.map(a => friendId(nodeId, a.partner_id))

test('#2479 成員 → 一對一夥伴 id：用成員的夥伴代號找，群組成員鍵（節點~視窗名）與夥伴名單鍵（節點/代號）兩邊對得起來', () => {
  const friends = new Map(rosterIds('H').map(id => [id, {}]))
  assert.deepEqual([...friends.keys()], [fid('H', '審稿'), fid('H', '財務')], '名單那邊的鍵是「節點/代號」，不是「節點/名字」')
  assert.equal(memberFriendId('H~審稿', PID('H', '審稿'), friends), fid('H', '審稿'), '前任回報的重現：成員 H~審稿 帶代號就要找得到')
  assert.equal(memberFriendId('H~財務', PID('H', '財務'), [{ id: fid('H', '財務') }]), fid('H', '財務'), '陣列（夥伴物件）也可以')
  assert.equal(memberFriendId('H~財務', PID('H', '財務'), [fid('H', '財務')]), fid('H', '財務'), '陣列（id 字串）也可以')
  assert.equal(memberFriendId('H~審稿', PID('H', '不認識'), friends), null, '代號不在夥伴名單')
  assert.equal(memberFriendId('W~審稿', PID('H', '審稿'), friends), null, '同一個代號、別台電腦的成員（節點不同）不是這一位')
  assert.equal(memberFriendId('H~審稿', PID('H', '審稿'), null), null, '名單讀不到')
  assert.match(MEMBER_NOT_FRIEND, /不在你的夥伴名單/)
})

test('#2479 成員沒有夥伴代號（後台還沒回報、舊資料、別人的 AI、真人）：不拿名字去撞名單，一律找不到', () => {
  // 名單裡同時放「新鍵（節點/代號）」與舊寫法（節點/名字）：舊寫法絕不能被名字撞到
  const friends = new Map([[fid('H', '審稿'), {}], ['H/審稿', {}], ['x:r2bbbbbb', {}], ['u:me', {}]])
  for (const noCode of [undefined, null, '', 'p_short', 'H/審稿', 42]) assert.equal(memberFriendId('H~審稿', noCode, friends), null, String(noCode))
  for (const bad of ['x:r2bbbbbb', '~u:me', '~owner', '~H~a', 'H~', 'H', '', 'H/審稿', null, 42]) assert.equal(memberFriendId(bad, PID('H', '審稿'), friends), null, String(bad))
})

test('#2479 memberPartners：只收自己名下視窗成員的夥伴代號（後台給什麼就收什麼，不用名字算）', () => {
  const members = [
    me, myAi('H~審稿', '審稿', PID('H', '審稿')), myAi('H~財務', '財務', PID('H', '財務'), { online: false }),
    myAi('H~舊成員', '舊成員', ''),   // 舊資料：後台還沒回報代號
    myAi('H~壞資料', '壞資料', 'not-a-code'),
    { key: 'x:r2bbbbbb', name: '報表', member_kind: 'ai', kind: 'ai', mine: false, engine: 'gpt', online: false, partner_id: PID('Z', '報表') },   // 別人名下的 AI：後台不會給，給了也不認（不是視窗成員）
    null, 'x', { key: 5 },
  ]
  assert.deepEqual(memberPartners(members), { 'H~審稿': PID('H', '審稿'), 'H~財務': PID('H', '財務') })
  for (const bad of [undefined, null, 'x', 42, {}]) assert.deepEqual(memberPartners(bad), {}, String(bad))
})

test('#2479 群組名單列與群組偽夥伴把成員的夥伴代號帶到畫面（電腦與手機同一份），點成員能對到名單上那位', () => {
  const members = [me, myAi('H~審稿', '審稿', PID('H', '審稿'), { online: false }), myAi('H~舊成員', '舊成員', '')]
  const rows = roomItems([{ id: 'g1', name: '群', members, mine: [] }])
  const pseudo = roomPseudoFriend(rows[0])
  assert.deepEqual(rows[0].partners, { 'H~審稿': PID('H', '審稿') })
  assert.deepEqual(pseudo.partners, rows[0].partners)
  assert.deepEqual(roomPseudoFriend({ chatId: 'c', name: 'g', count: 0 }).partners, {})
  const friends = new Map(rosterIds('H').map(id => [id, {}]))
  for (const key of ['H~審稿', 'H~舊成員']) {
    const id = memberFriendId(key, pseudo.partners[key], friends)
    assert.equal(id, key === 'H~審稿' ? fid('H', '審稿') : null, key)
  }
})
