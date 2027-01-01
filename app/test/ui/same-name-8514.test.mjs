import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMentions, unmatchedMentions } from '../../../supabase/functions/_shared/rooms.ts'
import { applyMention, markMentions, mentionMarks, mentionQuery, mentionTargets } from '../../ui/lib/chat/mention.mjs'
import { linkRefs } from '../../ui/lib/chat/msg-ref.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { memberRows } from '../../ui/lib/rooms/groups.mjs'
import { roomCardRows, withCardNotes } from '../../ui/lib/rooms/room-cards.mjs'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'

const human = (key, name, shown = name) => ({ key, name, label: name, display_label: shown, member_kind: 'human', kind: 'human', mine: false })
const ai = (key, name, shown) => ({ key, name, label: `${name}（小明）`, display_label: shown, member_kind: 'ai', kind: 'ai', mine: false, owner_name: '小明', online: true })
const FIRST = human('x:h1', '小美'), SECOND = human('x:h2', '小美', '小美（2）')
const LINE1 = ai('x:a1', '主線', '主線（小明）'), LINE2 = ai('x:a2', '主線', '主線#2（小明）')
const ALL = [FIRST, SECOND, LINE1, LINE2]
const LABELS = ['小美', '小美（2）', '主線（小明）', '主線#2（小明）']

test('#8514 選單、成員頁、可用額度兩位都列；後台編好的號不再多編一層', () => {
  assert.deepEqual(mentionTargets(ALL).map(t => t.label), LABELS)
  assert.deepEqual(memberRows(ALL).map(r => r.label), LABELS)
  const rows = roomCardRows([{ ai: 'x:a1', name: '主線', ask: 0, exec: 0 }, { ai: 'x:a2', name: '主線', ask: 4, exec: 1 }], ALL)
  assert.deepEqual(rows.map(r => [r.label, r.ask]), [['主線（小明）', 0], ['主線#2（小明）', 4]])
  assert.deepEqual(withCardNotes(mentionTargets(ALL), rows).filter(t => t.kind === 'ai').map(t => t.off === true), [true, false])
})

test('#8514 從選單選哪一位就叫到哪一位', () => {
  for (const m of ALL) {
    const body = `${applyMention('@', mentionQuery('@', 1), m.display_label).text}在嗎`
    assert.deepEqual([parseMentions(body, ALL), unmatchedMentions(body, ALL)], [[m.key], []], m.display_label)
    assert.deepEqual(parseMentions(body, [...ALL].reverse()), [m.key], '跟名單順序無關')
  }
})

test('#8514 分不出是哪一位、或那一位已經離開：不叫別人，說沒對上', () => {
  const said = (body, members) => [parseMentions(body, members), unmatchedMentions(body, members)]
  assert.deepEqual(said('@主線 看', ALL), [[], ['主線']])
  assert.deepEqual(said('@小美（2） 看', [FIRST, LINE1]), [[], ['小美（2）']])
  assert.deepEqual(said('@主線#2（小明） 看', [FIRST, LINE1]), [[], ['主線#2（小明）']])
  assert.deepEqual(said('@小美 看', [SECOND, human('x:h3', '小美', '小美（3）')]), [[], ['小美']])
  assert.deepEqual(said('@小美 看', [SECOND, LINE1]), [['x:h2'], []], '只剩一位時照樣叫得到')
  assert.deepEqual(said('@主線#12 看', [FIRST, LINE1]), [['x:a1'], []], '後面接單號照舊')
  assert.deepEqual(said('@AMY 看', [human('x:1', 'Amy'), human('x:2', 'amy', 'amy（2）')]), [['x:1'], []])
  const old = [{ ...LINE1, display_label: undefined }]
  assert.deepEqual(said('@主線（小明） 看', old), [['x:a1'], []])
})

test('#8514 第一位離開後，訊息上的兩個名字不混在一起', () => {
  const msg = (seq, m) => ({ seq, from: m.key, from_name: m.name, from_label: m.label, from_display_label: m.display_label, from_kind: 'human', relation: 'other', body: `第 ${seq} 句`, at: '2026-12-27T00:00:00Z' })
  const log = roomLog([msg(1, FIRST), msg(2, SECOND)], [], [SECOND, LINE1])
  assert.deepEqual(log.map(m => m.who), ['小美', '小美（2）'])
})

test('#8514 名字裡的 #2 不會變成跳到第 2 則的連結，名字外面的照舊', () => {
  const { labels, aiNames } = mentionMarks(ALL)
  const html = linkRefs(markMentions(renderMarkdown('@主線#2（小明） 看 #2 和 #3'), labels, aiNames), { room: true, lo: 1, hi: 9 })
  assert.ok(html.includes('<span class="mention">@主線#2（小明）</span>'), html)
  assert.equal(html.match(/data-ref="group"/g)?.length, 2)
})
