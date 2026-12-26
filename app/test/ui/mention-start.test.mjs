import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LINK_BEFORE, applyMention, mentionOptions, mentionQuery } from '../../ui/lib/chat/mention.mjs'

test('#7555 中文後面直接打 @ 就跳出成員選單，不用先空一格', () => {
  for (const [t, start] of [['麻煩@', 2], ['麻煩@小', 2], ['好，@小', 2], ['（@小', 1], ['「@小', 1], ['好！@小', 2], ['👍@小', 2]]) {
    const q = mentionQuery(t, t.length)
    assert.equal(q?.start, start, t)
    assert.equal(q.query, t.slice(start + 1), t)
  }
})

test('#7555 信箱、網址、帳號裡的 @ 照舊不跳', () => {
  for (const t of ['a@b', '信箱a@b', 'john.lee@g', 'a_b@c', '+1@x', 'https://x.example/@us', '@@小']) assert.equal(mentionQuery(t, t.length), null, t)
  assert.equal(mentionQuery('@', 0), null)
})

test('#7555 網址中間的 @ 不跳，網址後面空一格或接標點再打 @ 照樣跳', () => {
  for (const t of ['https://x.example/search?q=@小', 'https://x.example/p#@小', 'https://x.example/搜尋@小', 'www.x.example/?a=@asn', '看 http://x.example/a:@小']) assert.equal(mentionQuery(t, t.length), null, t)
  for (const t of ['https://x.example/a @小', 'https://x.example/a，@小', '（https://x.example/a）@小']) assert.equal(mentionQuery(t, t.length)?.start, t.length - 2, t)
})

test('#7555 哪裡算網址中間，跟後台同一條', () => {
  const back = readFileSync(new URL('../../../supabase/functions/_shared/rooms.ts', import.meta.url), 'utf8')
  assert.equal(back.match(/const LINK_BEFORE = (.+);/)[1], String(LINK_BEFORE))
})

test('#7555 全形的 ＠ 也算，選好後寫成半形，後台才認得', () => {
  const t = '麻煩＠小'
  const q = mentionQuery(t, t.length)
  assert.deepEqual(q, { start: 2, query: '小' })
  const [o] = mentionOptions([{ label: '小明', kind: 'human' }], q.query)
  assert.deepEqual(applyMention(t, q, o.label), { text: '麻煩@小明 ', caret: 6 })
})
