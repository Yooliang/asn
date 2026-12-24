import { test } from 'node:test'
import assert from 'node:assert/strict'
import { markMentions, mentionNames } from '../../ui/lib/chat/mention.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { roomItems, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'

const MEMBERS = [
  { key: '~u:me', name: '甲', label: '甲', display_label: '甲', member_kind: 'human', mine: true },
  { key: 'N~p01', name: 'p01', label: 'p01（甲）', display_label: 'p01（家用機）', member_kind: 'ai', mine: true },
  { key: 'x:r1aaaaaa', name: '乙', label: '乙', display_label: '乙', member_kind: 'human', mine: false },
  { key: 'x:r2bbbbbb', name: '同名', label: '同名（乙）', display_label: '同名（乙）', member_kind: 'ai', mine: false },
  { key: 'x:r3cccccc', name: '同名', label: '同名（丙）', display_label: '同名（丙）', member_kind: 'ai', mine: false },
]
const marks = text => [...markMentions(renderMarkdown(text), roomPseudoFriend(roomItems([{ id: 'g1', name: '群', members: MEMBERS }])[0]).mentionNames)
  .matchAll(/<span class="mention">([^<]+)<\/span>/g)].map(m => m[1])

test('別人點名我，我這邊也看得到標記', () => {
  assert.deepEqual(marks('@甲 看這裡 @乙 也看'), ['@甲', '@乙'])
})

test('只打夥伴名、別人那邊看到的全名、自己這邊的全名都標', () => {
  assert.deepEqual(marks('@p01 看，@p01（甲） 看，@p01（家用機） 看'), ['@p01', '@p01（甲）', '@p01（家用機）'])
})

test('同名的只標全名，名字後面接字的不標', () => {
  assert.deepEqual(marks('@同名 看 @同名（丙） 看 @p012 看 @甲乙 看'), ['@同名（丙）'])
})

test('沒有名字或名字帶 @ 的略過', () => {
  assert.deepEqual(mentionNames([null, {}, { name: 'a@b' }, { name: '丁' }]), ['丁'])
  assert.deepEqual(mentionNames(null), [])
})
