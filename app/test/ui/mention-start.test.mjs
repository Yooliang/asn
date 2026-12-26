import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyMention, mentionOptions, mentionQuery } from '../../ui/lib/chat/mention.mjs'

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

test('#7555 全形的 ＠ 也算，選好後寫成半形，後台才認得', () => {
  const t = '麻煩＠小'
  const q = mentionQuery(t, t.length)
  assert.deepEqual(q, { start: 2, query: '小' })
  const [o] = mentionOptions([{ label: '小明', kind: 'human' }], q.query)
  assert.deepEqual(applyMention(t, q, o.label), { text: '麻煩@小明 ', caret: 6 })
})
