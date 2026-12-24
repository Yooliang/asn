import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { myRoomName, roomItems, roomPseudoFriend, selfNameIn } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { composeReply, findQuoted, replyTarget } from '../../ui/lib/chat/reply-quote.mjs'

const human = (key, label, mine = false) => ({ key, label, member_kind: 'human', mine })
const ai = (key, label, mine = false) => ({ key, label, member_kind: 'ai', mine })
const room = members => ({ id: 'g1', name: '財務小組', members, mine: [{ member: '~u:me', unread: 0 }] })
const friendOf = members => roomPseudoFriend(roomItems([room(members)])[0])
const ME = { nick: '家裡電腦' }

test('群組裡我自己的名字用成員清單上那個，不用設備名', () => {
  const f = friendOf([ai('T~財務', '財務（牧陽）', true), human('x:a', '小明'), human('~u:me', '牧陽', true)])
  assert.equal(f.myName, '牧陽')
  assert.equal(selfNameIn(f, ME), '牧陽')
  assert.equal(myRoomName([human('x:a', '牧陽'), human('~u:me', '牧陽', true)]), '牧陽（2）', '同名時跟別人看到的一樣')
})

test('一對一照舊用設備名；成員清單還沒來就先用設備名，不會空白', () => {
  assert.equal(selfNameIn({ id: 'T/財務', nick: '財務', myName: '亂填' }, ME), '家裡電腦')
  assert.equal(selfNameIn(friendOf([]), ME), '家裡電腦')
  assert.equal(selfNameIn(friendOf([human('x:a', '小明')]), ME), '家裡電腦')
  assert.equal(selfNameIn(null, undefined), '')
  assert.equal(myRoomName(null), '')
})

test('在群組回覆自己說的話：送給大家看的引用寫我的名字，不寫設備名；點引用找得回原本那則', () => {
  const f = friendOf([human('x:a', '小明'), human('~u:me', '牧陽', true)])
  const log = [{ k: 'me', text: '明天十點開會' }, { k: 'them', who: '小明', text: '好' }]
  const meName = selfNameIn(f, ME)
  const target = replyTarget(log[0], { friend: f, meName, index: 0 })
  const sent = composeReply(target, '改十一點')
  assert.match(sent, /牧陽：明天十點開會/); assert.doesNotMatch(sent, /家裡電腦/)
  assert.equal(findQuoted(log, 2, { author: target.author, excerpt: target.excerpt }, { meName }), 0)
})

test('對話畫面每一處「我」的名字都走同一個算法', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/lib/chat/${f}`, import.meta.url), 'utf8')
  for (const f of ['chatpane/pane-talk.mjs', 'chatpane/pane-photo.mjs', 'chatpane/pane-menu.mjs', 'chatpane/template.mjs', 'chatpane.mjs']) assert.doesNotMatch(read(f), /\bme\.nick\b/, f)
  assert.equal((read('chatpane/template.mjs').match(/plain\(meName\)/g) ?? []).length, 2)
})
