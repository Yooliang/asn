// lib/partner-id.mjs：對話鍵與「使用者打的名字 → 代號」入口的純函式測試（#2479 名字根治，畫面端）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  friendId, hasTyped, isChatKey, isCurrentSavedFriend, isPartnerId, nameTakenTyped, procFriendId, procPidOf, resolveNewTyped, resolveTyped, sameAsCurrentName, takenNamesOf,
} from '../../ui/lib/partner-id.mjs'

const P1 = 'p_aaaaaaaaaaaaaaaaaaaa', P2 = 'p_bbbbbbbbbbbbbbbbbbbb'
const F = (node, partnerId, agent, extra = {}) => ({ node, partnerId, agent, nick: agent, id: friendId(node, partnerId), status: 'online', ...extra })

test('夥伴代號與對話鍵：只收 p_ 加 20 個小寫十六進位字元，節點格式不對就沒有鍵', () => {
  assert.equal(isPartnerId(P1), true)
  for (const bad of ['', 'p_', 'p_AAAAAAAAAAAAAAAAAAAA', 'p_aaaaaaaaaaaaaaaaaaa', 'p_aaaaaaaaaaaaaaaaaaaaa', 'x_aaaaaaaaaaaaaaaaaaaa', null, undefined, 42]) assert.equal(isPartnerId(bad), false, String(bad))
  assert.equal(friendId('W', P1), `W/${P1}`)
  assert.equal(friendId('W', '小武'), '', '名字不是代號：組不出鍵')
  assert.equal(friendId('', P1), '')
  assert.equal(friendId('W/x', P1), '', '節點有斜線不行')
  assert.equal(procFriendId('W', 30784), 'W/proc:30784')
  assert.equal(procFriendId('W', 0), '')
  assert.equal(procPidOf('pi #30784（前景）'), 30784)
  assert.equal(procPidOf('一般夥伴'), 0)
})

test('isChatKey：新格式（夥伴、程序、群組、通知）收，舊格式「節點/名字」與壞資料不收', () => {
  for (const ok of [`W/${P1}`, 'W/proc:30784', 'room:g3', 'notice:me']) assert.equal(isChatKey(ok), true, ok)
  for (const bad of ['W/小武', 'W/W-政策', 'n:W/小武', 'room:', 'room:有 空白', 'W/p_xyz', '', null, undefined, 7, {}, 'W/'.padEnd(300, 'a')]) assert.equal(isChatKey(bad), false, String(bad))
})

test('isCurrentSavedFriend：存檔好友要有代號、且鍵就是「節點/代號」；通知對話看通知鍵；舊格式丟掉', () => {
  assert.equal(isCurrentSavedFriend(F('W', P1, '小武')), true)
  assert.equal(isCurrentSavedFriend({ id: 'W/小武', node: 'W', agent: '小武' }), false, '舊格式：沒有代號')
  assert.equal(isCurrentSavedFriend({ id: `W/${P2}`, node: 'W', partnerId: P1, agent: '小武' }), false, '鍵與代號對不上')
  assert.equal(isCurrentSavedFriend({ id: 'notice:me', isNotice: true }), true)
  assert.equal(isCurrentSavedFriend({ id: 'W/小武', isNotice: true }), false)
  assert.equal(isCurrentSavedFriend(null), false)
})

test('resolveTyped：使用者打的名字換成名單上有代號的那一位；同名不只一位不猜；只算同一台電腦', () => {
  const friends = [F('W', P1, '小武'), F('W', P2, '小文', { status: 'offline' }), F('X', 'p_cccccccccccccccccccc', '小武')]
  assert.equal(resolveTyped(friends, 'W', '小武')?.id, `W/${P1}`)
  assert.equal(resolveTyped(friends, 'W', ' 小武 ')?.id, `W/${P1}`, '前後空白不算')
  assert.equal(resolveTyped(friends, 'W', '小文')?.id, `W/${P2}`)
  assert.equal(resolveTyped(friends, 'W', '小文', { live: true }), null, 'live：離線的不算')
  assert.equal(resolveTyped(friends, 'W', '不存在'), null)
  assert.equal(resolveTyped(friends, 'W', ''), null)
  const twins = [F('W', P1, '同名'), F('W', P2, '同名')]
  assert.equal(resolveTyped(twins, 'W', '同名'), null, '同名兩位：分不出是哪一位，回 null，不猜')
  assert.equal(resolveTyped([{ node: 'W', agent: '小武', nick: '小武' }], 'W', '小武'), null, '沒有代號的條目換不出代號')
  assert.equal(resolveTyped([F('W', P1, '啟動中', { pending: true })], 'W', '啟動中'), null, '啟動中的暫時列不算')
})

test('#4214 resolveNewTyped：開新夥伴的第一句話只送新出現的那位，同名舊夥伴不算', () => {
  const oldOne = F('W', P1, '同名')
  const newOne = F('W', P2, '同名')
  assert.equal(resolveNewTyped([oldOne], 'W', '同名', [oldOne.id]), null, '只有舊的：不送給舊的')
  assert.equal(resolveNewTyped([oldOne, newOne], 'W', '同名', [oldOne.id])?.id, newOne.id, '新的出現了：送新的，不因同名兩位分不出')
  assert.equal(resolveNewTyped([newOne], 'W', '同名', [])?.id, newOne.id)
  assert.equal(resolveNewTyped([oldOne, F('W', P2, '同名', { status: 'offline' })], 'W', '同名', [oldOne.id]), null, '新的還沒上線：不送')
})

test('hasTyped／nameTakenTyped／sameAsCurrentName／takenNamesOf：撞名與改名檢查', () => {
  const friends = [F('W', P1, '小武'), F('W', P2, '小文'), F('X', 'p_cccccccccccccccccccc', '小丙')]
  assert.equal(hasTyped(friends, 'W', '小武'), true)
  assert.equal(hasTyped(friends, 'W', '小丙'), false, '別台電腦的不算')
  assert.equal(nameTakenTyped(friends, 'W', '小文'), true)
  assert.equal(nameTakenTyped(friends, 'W', '小文', P2), false, '改名的那一位自己不算撞名')
  assert.equal(nameTakenTyped(friends, 'W', '全新的名字'), false)
  assert.equal(sameAsCurrentName(friends[0], '小武'), true)
  assert.equal(sameAsCurrentName(friends[0], '小文'), false)
  assert.deepEqual(takenNamesOf(friends, 'W'), ['小武', '小文'])
})
