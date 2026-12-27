import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMentions, unmatchedMentions } from '../../../supabase/functions/_shared/rooms.ts'
import { applyMention, markMentions, mentionQuery, mentionTargets } from '../../ui/lib/chat/mention.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { composeReply, findQuoted, replyTarget } from '../../ui/lib/chat/reply-quote.mjs'
import { myRoomName, roomItems, roomLog, roomPseudoFriend, selfNameIn } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { cardSubmitView } from '../../ui/lib/rooms/card-submit.mjs'
import { confirmCards, groupErrorText, memberRows } from '../../ui/lib/rooms/groups.mjs'
import { offlineNames, quotaOutNames } from '../../ui/lib/rooms/group-offline.mjs'
import { cardWarn, roomCardRows, withCardNotes } from '../../ui/lib/rooms/room-cards.mjs'

const human = (key, name, extra = {}) => ({ key, name, label: name, display_label: name, member_kind: 'human', kind: 'human', mine: false, owner_name: name, ...extra })
const ai = (key, name, owner, extra = {}) => ({ key, name, label: `${name}（${owner}）`, display_label: `${name}（${owner}）`, member_kind: 'ai', kind: 'ai', mine: false, owner_name: owner, online: true, ...extra })
const OWNER = '雅婷~Yating'
const BOT = `小虎（${OWNER}）`
const ME = human('~u:me', '小美', { mine: true })
const MEMBERS = [
  ME, human('x:aaaa1111', OWNER), human('x:bbbb2222', 'Amy~Lin'), human('x:cccc3333', '小美~♡'), human('x:dddd4444', '快樂 ~ 小明'),
  ai('x:eeee5555', '小虎', OWNER), ai('n9~小貓', '小貓', '小美', { mine: true, display_label: '小貓（家裡~電腦）' }),
]
const bare = members => members.map(({ display_label, ...m }) => m)
const friendOf = members => roomPseudoFriend(roomItems([{ id: 'g1', name: '群', members }])[0])

test('名字有波浪號的主人、客人、AI：選單是完整名字，選了送出去後台對得到那一位', () => {
  const targets = friendOf(MEMBERS).mentionable
  assert.deepEqual(targets.map(t => t.label), [OWNER, 'Amy~Lin', '小美~♡', '快樂 ~ 小明', BOT, '小貓（家裡~電腦）'])
  for (const { label } of targets) {
    const body = `${applyMention('@', mentionQuery('@', 1), label).text}幫我看`
    assert.deepEqual(parseMentions(body, MEMBERS), [MEMBERS.find(m => m.display_label === label).key], label)
    assert.deepEqual(unmatchedMentions(body, MEMBERS), [], label)
    assert.ok(markMentions(renderMarkdown(body), [label]).includes(`<span class="mention">@${label}</span>`), label)
  }
})

test('名字有波浪號：成員清單、離線與額度用完的提示都是完整名字', () => {
  assert.deepEqual(memberRows(MEMBERS).map(r => r.label), ['小美', OWNER, 'Amy~Lin', '小美~♡', '快樂 ~ 小明', BOT, '小貓（家裡~電腦）'])
  assert.deepEqual(memberRows([human('x:a', 'Amy~Lin'), human('x:b', 'Amy~Lin')]).map(r => r.label), ['Amy~Lin', 'Amy~Lin（2）'])
  assert.deepEqual(offlineNames(MEMBERS.map(m => ({ ...m, online: false }))).map(n => n.label), [BOT, '小貓（家裡~電腦）'])
  assert.deepEqual(quotaOutNames(MEMBERS.map(m => ({ ...m, quota_out: true }))).map(n => n.label), [BOT, '小貓（家裡~電腦）'])
})

test('名字有波浪號：名額卡的名字接得上選單，沒額度時叫得出主人全名', () => {
  const rows = roomCardRows([{ ai: 'x:eeee5555', name: '小虎', ask: 0, exec: 3 }], MEMBERS)
  assert.deepEqual(rows.map(r => [r.label, r.owner]), [[BOT, OWNER], ['小貓（家裡~電腦）', '']])
  assert.equal(withCardNotes(mentionTargets(MEMBERS), rows).find(t => t.label === BOT).cards, '沒額度')
  assert.equal(cardWarn(`@${BOT} 幫我看`, rows), `${BOT}沒額度了，可以請主人${OWNER}補；照樣能跟大家聊天`)
})

test('名字有波浪號：確認卡、引用作者、叫醒順序、已讀名單、清單最後一句都是完整名字', () => {
  assert.equal(confirmCards([{ id: 'aaaaaaa1', status: 'pending', requester_name: '小虎', requester_owner: OWNER }])[0].requester, BOT)
  const said = { from_kind: 'ai', from: 'x:eeee5555', from_name: '小虎', from_label: BOT, from_display_label: BOT, relation: 'other', at: '2026-12-25T10:00:00Z' }
  const log = roomLog([
    { ...said, seq: 1, body: '好', wake_info: [{ key: 'x:eeee5555', label: BOT, rank: 1, hold: false }, { key: 'x:ffff6666', label: '小狗（Amy~Lin）', rank: 0, hold: true }] },
    { seq: 2, from: '~u:me', from_kind: 'human', relation: 'mine', from_display_label: '小美', body: '嗨', at: '2026-12-25T10:01:00Z', read_count: 1, read_total: 2, read_by: [OWNER], unread_by: ['Amy~Lin'],
      reply_to: { seq: 1, from: 'x:gone7777', from_label: BOT, from_display_label: BOT, excerpt: '好' } },
  ], ['~u:me'], MEMBERS)
  assert.equal(log[0].who, BOT)
  assert.deepEqual(log[0].wake, [{ label: BOT, off: false }, { label: '小狗（Amy~Lin）', off: true }])
  assert.equal(log[1].reply.author, BOT)
  assert.deepEqual([log[1].rd.by, log[1].rd.un], [[OWNER], ['Amy~Lin']])
  assert.equal(replyTarget(log[0], { friend: friendOf(MEMBERS), index: 0 }).mention, BOT)
  assert.equal(roomItems([{ id: 'g1', name: '群', members: MEMBERS, last_body: '您好', last_from_name: OWNER, last_from_kind: 'human' }])[0].last, `${OWNER}：您好`)
})

test('#8144 自己的名字有波浪號：在群組回覆自己，送出去的引用寫完整名字，也找得回原本那則', () => {
  const nameOf = members => selfNameIn(friendOf(members), { nick: '家裡電腦' })
  for (const mine of [OWNER, '小美~♡', '快樂 ~ 小明']) {
    const members = [human('~u:me', mine, { mine: true }), ai('x:eeee5555', '小虎', '阿明')]
    const meName = nameOf(members)
    assert.equal(meName, mine)
    const log = [{ k: 'me', text: '我先說' }]
    const target = replyTarget(log[0], { friend: friendOf(members), meName, index: 0 })
    assert.ok(composeReply(target, '補一句').includes(`回覆 ${mine}：我先說`), mine)
    assert.equal(findQuoted(log, 1, { author: target.author, excerpt: target.excerpt }, { meName }), 0)
  }
  assert.equal(myRoomName([human('x:a', OWNER), human('~u:me', OWNER, { mine: true })]), `${OWNER}（2）`)
  assert.equal(nameOf(bare([human('~u:me', 'n9~小美', { mine: true })])), '小美')
})

test('帶不進來的夥伴：用挑選清單上看到的名字，清單上沒有的不露出節點代號', () => {
  const raw = 'relay_group HTTP 400 bad_member:n9~小虎'
  assert.equal(groupErrorText(raw, [{ key: 'n9~小虎', label: '小虎~備用', device: '' }]), '「小虎~備用」不在你的名單裡，帶不進來。')
  assert.equal(groupErrorText(raw, []), '「小虎」不在你的名單裡，帶不進來。')
})

test('後台沒給顯示名稱的舊資料：選單、成員清單、離線、名額卡、引用都不露出節點代號', () => {
  const old = [ME, ai('n9~小虎', 'n9~小虎', '阿明', { online: false, quota_out: false }), ai('n9~小狗', 'n9~小狗', '阿明', { quota_out: true })]
  for (const members of [bare(old), old.map(m => ({ ...m, display_label: ' ' })), old.map(({ display_label, label, ...m }) => m)]) {
    const seen = [
      ...mentionTargets(members), ...memberRows(members), ...offlineNames(members), ...quotaOutNames(members),
      ...roomCardRows([{ ai: 'n9~小虎', ask: 1, exec: 1 }, { ai: 'gone', name: 'n9~小鳥', ask: 1, exec: 1 }], members),
    ].map(r => r.label)
    assert.equal(seen.length, 9)
    assert.doesNotMatch(seen.join('｜'), /n9~/)
    assert.match(seen.join('｜'), /小虎.*小狗.*小鳥/)
  }
  assert.equal(roomLog([{ seq: 2, from: '~u:me', relation: 'mine', body: '嗨', reply_to: { seq: 1, from: 'n9~小虎', from_label: 'n9~小虎', excerpt: '好' } }], ['~u:me'], [])[0].reply.author, '小虎')
  assert.equal(cardSubmitView({ ai_name: 'n9~小虎' }).title, '小虎想幫你做這件事')
})

test('名字裡塞節點代號、成員代號或 @：不會顯示成別人的名字，選單也不會指到別人', () => {
  const real = [ME, human('x:aaaa1111', '阿海'), ai('n9~小虎', '小虎', '小美', { mine: true, display_label: '小虎（家用機）' })]
  const names = ['x~阿海', '阿海 x:0b9c8f3a-1111', 'n9~小虎', 'N9~小虎', 'x:aaaa1111', '阿海@x']
  names.forEach((name, i) => {
    const fake = human(`x:ffff000${i}`, name)
    for (const members of [[...real, fake], [fake, ...real]]) {
      assert.deepEqual(memberRows(members).filter(r => r.ref === fake.key).map(r => r.label), [name])
      assert.deepEqual(memberRows(members).filter(r => r.label === '阿海').map(r => r.ref), ['x:aaaa1111'])
      for (const { label } of mentionTargets(members)) assert.deepEqual(parseMentions(`@${label} 看`, members), [members.find(m => m.display_label === label).key], `${name} → ${label}`)
      assert.ok(mentionTargets(members).some(t => t.label === '阿海') && mentionTargets(members).some(t => t.label === '小虎（家用機）'))
    }
  })
  assert.deepEqual(mentionTargets([...real, ...names.map((n, i) => human(`x:ffff000${i}`, n))]).map(t => t.label), ['阿海', 'x~阿海', '阿海 x:0b9c8f3a-1111', '阿海@x', '小虎（家用機）'])
})
