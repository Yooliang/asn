// 群組 @ 點名（#226）：輸入 @ 的成員選單、選好寫回輸入框、訊息裡 @名字 變小標記；後台沿用從內文解析點名，不另送欄位。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MENTION_MORE_HINT, applyMention, markMentions, mentionOptions, mentionQuery, mentionTargets } from '../../ui/lib/chat/mention.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { roomItems, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(path.join(root, 'package.json'))
const { compile } = require('@vue/compiler-dom')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const chatpane = jsSource('ui/lib/chat/chatpane.mjs')
const tpl = /CHATPANE_TEMPLATE = `([\s\S]*?)`\n/.exec(chatpane)[1]

const MEMBERS = [
  { key: '~u:me', label: '牧陽', member_kind: 'human', mine: true },
  { key: 'T~財務', label: '財務（牧陽）', member_kind: 'ai', mine: true },
  { key: 'x:r1aaaaaa', label: '擁有者', member_kind: 'human', mine: false },
  { key: 'x:r2bbbbbb', label: '報表（擁有者）', member_kind: 'ai', mine: false },
  { key: 'x:r3cccccc', label: '擁有者', member_kind: 'human', mine: false },
]

test('可點名的成員：不含自己、同名只留一個、真人在前；只給標示與種類，不含鍵', () => {
  const t = mentionTargets(MEMBERS)
  assert.deepEqual(t, [{ label: '擁有者', kind: 'human' }, { label: '財務（牧陽）', kind: 'ai' }, { label: '報表（擁有者）', kind: 'ai' }])
  assert.deepEqual(mentionTargets(null), [])
  assert.deepEqual(mentionTargets([{ key: 'x:1', label: '' }, null, { label: 'a\nb', member_kind: 'ai' }]), [], '沒名字、名字有換行的不給點')
})

test('打 @ 的位置：行首或空白後才算；游標前有空白就結束；太長不算', () => {
  assert.deepEqual(mentionQuery('@', 1), { start: 0, query: '' })
  assert.deepEqual(mentionQuery('請 @小', 4), { start: 2, query: '小' })
  assert.deepEqual(mentionQuery('a\n@財', 4), { start: 2, query: '財' })
  assert.equal(mentionQuery('信箱a@b', 5), null, '前面不是空白＝不是點名')
  assert.equal(mentionQuery('@擁有者 你好', 7), null, '@名字 之後已經空白')
  assert.equal(mentionQuery('@' + 'x'.repeat(21), 22), null)
  assert.equal(mentionQuery('沒有', 2), null)
  assert.deepEqual(mentionQuery('hi @a', undefined), { start: 3, query: 'a' }, '沒給游標就看結尾')
})

test('選單選項：依打到的字篩選、開頭相符的排前面、帶徽章文字', () => {
  const t = mentionTargets(MEMBERS)
  assert.deepEqual(mentionOptions(t, '').map(o => o.label), ['擁有者', '財務（牧陽）', '報表（擁有者）'])
  assert.deepEqual(mentionOptions(t, '擁有者').map(o => o.label), ['擁有者', '報表（擁有者）'])
  assert.deepEqual(mentionOptions(t, '報').map(o => [o.label, o.badge]), [['報表（擁有者）', 'AI']])
  assert.deepEqual(mentionOptions(t, 'zzz'), [])
  assert.equal(mentionOptions(t, '')[0].badge, '真人')
})

test('選好一位：換成完整名字加空白，游標在空白後；後台解析 @名字 的格式就是這個', () => {
  const q = mentionQuery('請 @報 看', 4)
  const r = applyMention('請 @報 看', q, '報表（擁有者）')
  assert.equal(r.text, '請 @報表（擁有者） 看', '後面本來就有空白就不再多加')
  assert.equal(r.text.slice(0, r.caret), '請 @報表（擁有者） ')
  const e = applyMention('@', mentionQuery('@', 1), '擁有者')
  assert.deepEqual(e, { text: '@擁有者 ', caret: 5 })
})

test('訊息裡的 @名字 變小標記：長名字優先、名字後面要是結尾／空白／標點；程式碼與連結裡不動；內文照樣跳脫', () => {
  const labels = ['擁有者', '報表（擁有者）', '報表']
  const out = markMentions(renderMarkdown('@報表（擁有者） 請看，@擁有者：好嗎？ @擁有者們 與 `@擁有者` 與 a@擁有者'), labels)
  assert.match(out, /<span class="mention">@報表（擁有者）<\/span> 請看/)
  assert.match(out, /<span class="mention">@擁有者<\/span>：好嗎/)
  assert.doesNotMatch(out, /@擁有者<\/span>們/, '名字後面接中文字不算點名（後台也不算）')
  assert.match(out, /<code>@擁有者<\/code>/, '程式碼裡不加標記')
  assert.equal((out.match(/class="mention"/g) ?? []).length, 3, '最後的 a@擁有者 因為前面不是空白，後台不算；顯示也一致')
  // 跳脫：名字有特殊字元時標記裡仍是安全文字
  const evil = markMentions(renderMarkdown('@<b>x</b> 你好'), ['<b>x</b>'])
  assert.doesNotMatch(evil, /<b>/)
  assert.equal(markMentions('<p>沒有</p>', ['擁有者']), '<p>沒有</p>')
  assert.equal(markMentions('<p>@擁有者</p>', []), '<p>@擁有者</p>')
})

test('群組列與假夥伴帶著可點名的成員（對話畫面用來開選單）', () => {
  const rows = roomItems([{ id: 'g1', name: '群', members: MEMBERS, mine: [] }])
  assert.deepEqual(rows[0].mentionable.map(t => t.label), ['擁有者', '財務（牧陽）', '報表（擁有者）'])
  assert.deepEqual(roomPseudoFriend(rows[0]).mentionable.map(t => t.label), ['擁有者', '財務（牧陽）', '報表（擁有者）'])
  assert.deepEqual(roomPseudoFriend(roomItems([{ id: 'g2', name: '空' }])[0]).mentionable, [])
})

test('對話樣板：群組輸入框有 @ 選單，群組內文用標記後的內文；樣板能編譯；選單不顯示鍵', () => {
  const errs = []
  compile(tpl, { onError: e => errs.push(e.message) })
  assert.deepEqual(errs, [])
  assert.match(tpl, /<ul class="mention-menu"[^>]*v-if="mention"[^>]*role="listbox"/)
  assert.match(tpl, /v-for="\(o, i\) in mention\.options"/)
  assert.match(tpl, /@input="onDraftInput"/)
  assert.match(tpl, /v-html="bodyHtml\(shownBody\(m\)\.text, m, innerTab\(m\)\)"/)
  assert.match(chatpane, /markMentions\(renderMarkdown\(text, \{ ai: fromAi\(m\) \}\), props\.friend\?\.marks\?\.labels, props\.friend\?\.marks\?\.aiNames\)/)
  assert.doesNotMatch(tpl.slice(tpl.indexOf('mention-menu'), tpl.indexOf('mention-menu') + 600), /\.key|\.ref|member/)
  assert.match(chatpane, /function onEnter\(ev\) \{\s*if \(mention\.value\) \{ ev\.preventDefault\(\); pickMention\(\); return \}/)
})

test('成員超過 8 位：打 @ 全部列出，最晚加入的也點得到（0.2.0 起漏掉第 9 位）；篩選與排序照舊', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ key: `x:r${i}`, label: `夥伴${i + 1}（工作機）`, member_kind: 'ai', mine: false }))
  const t = mentionTargets([{ key: '~u:me', label: '牧陽', member_kind: 'human', mine: true }, ...many])
  const all = mentionOptions(t, '')
  assert.equal(all.length, 12)
  assert.equal(all.at(-1).label, '夥伴12（工作機）')
  assert.deepEqual(mentionOptions(t, '夥伴12').map(o => o.label), ['夥伴12（工作機）'])
  assert.equal(mentionOptions(t, '夥伴1').length, 4, '夥伴1、10、11、12')
})

test('選單接線：看得出能往下滑、上下鍵走到的那一列會捲進可視範圍、滑到底提示就收起來', () => {
  assert.match(MENTION_MORE_HINT, /往下滑/)
  assert.match(tpl, /class="mention-more" v-if="mentionMore"/)
  assert.match(tpl, /ref="menuEl"[^>]*@scroll\.passive="syncMore"/)
  assert.match(chatpane, /scrollHeight - el\.scrollTop - el\.clientHeight > 4/)
  assert.match(chatpane, /querySelector\('button\.on'\)\?\.scrollIntoView\(\{ block: 'nearest' \}\)/)
  const key = /function onComposeKey[\s\S]*?afterMenu\(\)/.exec(chatpane)
  assert.ok(key, '上下鍵移動後要捲動到目前那一列')
  assert.doesNotMatch(read('ui', 'lib', 'chat/mention.mjs'), /list\.slice\(|MENTION_MAX_OPTIONS/, '選單不再截人數')
})

test('#7752 兩邊看到的 AI 名字不一樣，點名在兩邊都標得出來；點到自己也標', () => {
  const host = [
    { key: '~u:a', name: '擁有者', label: '擁有者', display_label: '擁有者', member_kind: 'human', mine: true },
    { key: '~u:b', name: '阿明', label: '阿明', display_label: '阿明', member_kind: 'human' },
    { key: 'A~小幫手', name: '小幫手', label: '小幫手（擁有者）', display_label: '小幫手（工作機）', member_kind: 'ai', mine: true },
  ]
  const guest = host.map(m => ({ ...m, mine: m.key === '~u:b', display_label: m.label }))
  const seen = (members, body) => {
    const { marks } = roomPseudoFriend(roomItems([{ id: 'g1', name: '群', members }])[0])
    return [...markMentions(renderMarkdown(body), marks.labels, marks.aiNames).matchAll(/<span class="mention">(.*?)<\/span>/g)].map(x => x[1])
  }
  for (const [who, members] of [['主人', host], ['對方', guest]]) {
    assert.deepEqual(seen(members, '@小幫手（擁有者） 看一下'), ['@小幫手（擁有者）'], who)
    assert.deepEqual(seen(members, '@小幫手（工作機） 看一下'), ['@小幫手（工作機）'], who)
    assert.deepEqual(seen(members, '@擁有者 和 @阿明（請假） 你們好'), ['@擁有者', '@阿明'], who)
    assert.deepEqual(seen(members, '@路人 `@擁有者` @小幫手們'), [], who)
  }
  assert.deepEqual(mentionTargets(host).map(t => t.label), ['阿明', '小幫手（工作機）'], '打 @ 的清單照舊不放自己')
})

const seenIn = (members, body) => {
  const { marks } = roomPseudoFriend(roomItems([{ id: 'g1', name: '群', members }])[0])
  return [...markMentions(renderMarkdown(body), marks.labels, marks.aiNames).matchAll(/<span class="mention">(.*?)<\/span>/g)].map(x => x[1])
}

test('#7752 名字帶「~」的人被點名照樣標，和 @ 清單給的字一樣', () => {
  const members = [
    { key: 'x:r1', name: '小~王', label: '小~王', display_label: '小~王', member_kind: 'human' },
    { key: 'x:r2', name: '阿明', label: '阿明', display_label: '阿明', member_kind: 'human' },
    { key: 'x:r3', name: '小~幫', label: '小~幫（阿明）', display_label: '小~幫（家用機）', member_kind: 'ai' },
  ]
  for (const { label } of mentionTargets(members)) assert.deepEqual(seenIn(members, `@${label} 在嗎`), [`@${label}`])
  assert.deepEqual(seenIn(members, '@小~王 在嗎，@小~幫（阿明） 和 @小~幫（工作機） 看，@王 不算'), ['@小~王', '@小~幫（阿明）', '@小~幫（工作機）'])
})

test('#7742 兩位同名：只打名字不標，後台也不會點到；寫出是哪一位才標', () => {
  const twin = (key, who) => ({ key, name: '同名', label: `同名（${who}）`, display_label: `同名（${who}）`, member_kind: 'ai' })
  const members = [twin('x:r2', '乙'), twin('x:r3', '丙'), { key: 'N~p01', name: 'p01', label: 'p01（甲）', display_label: 'p01（家用機）', member_kind: 'ai', mine: true }]
  assert.deepEqual(seenIn(members, '@同名 看 @同名（丙） 看 @同名（工作機） 看 @p01 看 @p012 看'), ['@同名（丙）', '@同名（工作機）', '@p01'])
})
