import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMentions, unmatchedMentions } from '../../../supabase/functions/_shared/rooms.ts'
import { applyMention, markMentions, mentionMarks, mentionOptions, mentionQuery, mentionTargets } from '../../ui/lib/chat/mention.mjs'
import { hasMention, mentionedIn } from '../../ui/lib/chat/mention-match.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { composeReply, replyTarget } from '../../ui/lib/chat/reply-quote.mjs'
import { roomItems, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { cardWarn, roomCardRows } from '../../ui/lib/rooms/room-cards.mjs'

const human = (key, name, extra = {}) => ({ key, name, label: name, display_label: name, member_kind: 'human', kind: 'human', mine: false, owner_name: name, ...extra })
const ai = (key, name, owner, extra = {}) => ({ key, name, label: `${name}（${owner}）`, display_label: `${name}（${owner}）`, member_kind: 'ai', kind: 'ai', mine: false, owner_name: owner, online: true, ...extra })
const friendOf = members => roomPseudoFriend(roomItems([{ id: 'g1', name: '群', members }])[0])
const plain = (key, name) => ai(key, name, '我', { mine: true, label: name, display_label: name })
const LINE = '小明@台南'
const MEMBERS = [human('~u:me', '小美', { mine: true }), human('x:aaaa1111', LINE), ai('x:bbbb2222', '小虎', LINE), human('x:cccc3333', '台南'), human('x:dddd4444', 'Amy  Lin'), human('x:eeee5555', '阿海＠高雄'), plain('n1~主線', '主線'), plain('n1~主線2', '主線2')]
const keysOf = body => parseMentions(body, MEMBERS)
const reply = (name, draft) => composeReply(replyTarget({ k: 'them', who: name, text: '改這裡' }, { friend: friendOf(MEMBERS), index: 0 }), draft).split('\n')[1]

test('#8426 回覆某一位，草稿點了名字更長的另一位：兩位都叫到', () => {
  assert.equal(reply('主線', '@主線2 你也看一下'), '@主線 @主線2 你也看一下')
  assert.deepEqual(keysOf(reply('主線', '@主線2 你也看一下')).sort(), ['n1~主線', 'n1~主線2'])
  assert.equal(reply('主線2', '@主線 你也看一下'), '@主線2 @主線 你也看一下')
})

test('#8426 回覆時已經點了同一位，半形全形都不重複加', () => {
  for (const draft of ['@主線 好', '＠主線 好', '好，@主線，照做']) assert.equal(reply('主線', draft), draft)
  assert.equal(reply(LINE, `@${LINE} 好`), `@${LINE} 好`)
  assert.equal(reply('台南', `@${LINE} 好`), `@台南 @${LINE} 好`)
})

test('#8426 名字有 @ 或連續空格：選單列得出來，選了只叫到那一位，也不說不在群組', () => {
  const targets = mentionTargets(MEMBERS)
  for (const label of [LINE, `小虎（${LINE}）`, 'Amy  Lin', '阿海＠高雄', '台南']) {
    assert.ok(targets.some(t => t.label === label), label)
    const body = `${applyMention('@', mentionQuery('@', 1), label).text}在嗎`
    assert.deepEqual(keysOf(body), [MEMBERS.find(m => m.display_label === label).key], label)
    assert.deepEqual(unmatchedMentions(body, MEMBERS), [], label)
    assert.ok(markMentions(renderMarkdown(body), [label]).includes('<span class="mention">@'), label)
  }
})

test('#8426 名字有 @，自己一個字一個字打：選單一直是那一位，選了不會把前半截留兩次', () => {
  const targets = mentionTargets(MEMBERS)
  for (const typed of ['@小明', '@小明@', '@小明@台', '請 @小明@台']) {
    const q = mentionQuery(typed, typed.length, targets)
    assert.ok(mentionOptions(targets, q.query).some(o => o.label === LINE), typed)
    assert.equal(applyMention(typed, q, LINE).text.replace('請 ', ''), `@${LINE} `, typed)
  }
  assert.deepEqual(mentionQuery('@小美@台', 5, targets), { start: 3, query: '台' }, '前面不是同一個名字，照舊從後面那個 @ 算')
})

test('#8426 真的不在群組的名字照樣說，跟在有 @ 的名字後面也說', () => {
  assert.deepEqual(unmatchedMentions(`@${LINE} @阿保 看`, MEMBERS), ['阿保'])
  assert.deepEqual(unmatchedMentions('@小明@高雄 看', MEMBERS), ['小明@高雄', '高雄'])
  assert.deepEqual(unmatchedMentions('寄到 wang.a@b.com', MEMBERS), [])
})

test('#8426 全形＠跟半形一樣：有底色、沒額度會提醒、選單標記不重複加', () => {
  const { labels, aiNames } = mentionMarks(MEMBERS)
  for (const at of ['@', '＠']) {
    assert.ok(markMentions(renderMarkdown(`${at}主線 在嗎`), labels, aiNames).includes(`<span class="mention">${at}主線</span>`), at)
    assert.deepEqual(mentionedIn(`${at}主線 在嗎`, ['主線', '主線2']), ['主線'], at)
    assert.equal(hasMention(`${at}主線 在嗎`, '主線', labels), true, at)
    const rows = roomCardRows([{ ai: 'x:bbbb2222', name: '小虎', ask: 0, exec: 0 }], MEMBERS)
    assert.ok(cardWarn(`${at}小虎（${LINE}） 在嗎`, rows).startsWith(`小虎（${LINE}）沒額度了`), at)
  }
  assert.deepEqual(mentionedIn(`@${LINE} 在嗎`, [LINE, '台南']), [LINE])
})
