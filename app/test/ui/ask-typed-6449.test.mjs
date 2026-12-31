import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { AsnAskBody } from '../../ui/parts/ask-box.mjs'
import { decideArgs, normalizeList, optionsView } from '../../ui/lib/notice/perm-ask.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

const NOW = Date.parse('2026-12-31T00:00:00Z')
const FULL = [{ n: 1, label: 'PostgreSQL', kind: 'other' }, { n: 2, label: 'SQLite', kind: 'other' }]
const TYPED = [{ n: 3, label: 'Type your answer here' }]
const cur = o => normalizeList({ requests: [{ id: '11111111-2222-3333-4444-555555555555', node: 'Q', window_name: 'demo', prompt_text: '要用哪一種資料庫？', complete: true, options: [], options_full: FULL, risk: { codes: [], uncertain: false }, body_hash: 'a'.repeat(64), expires_at: '2026-12-31T00:10:00Z', ...o }] }, () => '辦公室', NOW)[0]
const brief = c => optionsView(c).map(o => [o.n, o.blocked === true, o.note ?? ''])

const draw = (c, more = {}) => {
  const calls = []
  const acts = Object.fromEntries(['press', 'holdStart', 'holdKey'].map(k => [k, o => calls.push([k, o.n])]))
  const m = mountComponent(AsnAskBody, { ask: { cur: c, busy: false, armed: true, error: '', waiting: false, result: null, ...more }, view: { opts: optionsView(c), risk: null, trunc: '', held: false }, holding: null, acts: { ...acts, holdEnd() {}, holdKeyUp() {} } })
  return { m, calls, btns: m.findAll('.m-term-opt') }
}

test('#6449 要打字的那一項留在原位、不能按、寫原因；其他的照樣能按', () => {
  const c = cur({ options_typed: TYPED })
  assert.deepEqual(brief(c), [[1, false, ''], [2, false, ''], [3, true, t('ask.typed_there')]])
  assert.equal(brief({ ...c, own: true })[2][2], t('ask.typed_here'), '自己這台的，請人到它的終端畫面')
  assert.equal(decideArgs(c, 3), null, '不管從哪條路來都送不出去')
  assert.equal(decideArgs(c, 2).choiceN, 2)
  const { m, calls, btns } = draw(c)
  try {
    assert.deepEqual(btns.map(b => b.disabled), [false, false, true])
    assert.ok(btns[2].classList.contains('st-blocked'))
    assert.equal(btns[2].getAttribute('aria-describedby'), 'perm-note-3')
    assert.equal(m.find('#perm-note-3').textContent, t('ask.typed_there'))
    btns.forEach(b => b.click())
    assert.deepEqual(calls, [['press', 1], ['press', 2]])
  } finally { m.unmount() }
})

test('#6449 選項寫在原文裡的，要打字的那一項也一起收進按鈕，不重複說兩次', () => {
  const c = cur({ prompt_text: '要用哪個？\n\n  1. 甲\n  2. Type something else\n  3. 乙', options_full: [{ n: 1, label: '甲', kind: 'other' }, { n: 3, label: '乙', kind: 'other' }], options_typed: [{ n: 2, label: 'Type something else' }] })
  const { m, btns } = draw(c)
  try {
    assert.deepEqual(btns.map(b => b.querySelector('.m-opt-t').textContent), ['甲', 'Type something else', '乙'])
    assert.equal(m.find('.m-perm-text').textContent.trim(), '要用哪個？')
    assert.equal(m.findAll('.asn-note').length, 0)
  } finally { m.unmount() }
})

test('#6449 按了「不要」之後等你說怎麼改的，按之前就先說接下來怎麼做', () => {
  const full = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 3, label: 'No, and tell Codex what to do differently', kind: 'deny' }]
  assert.deepEqual(brief(cur({ options_full: full, tells_after: [3] })), [[1, false, ''], [3, false, t('ask.tell_after')]])
  assert.deepEqual(brief(cur({ options_full: full, tells_after: [1, 9, 'x'] })).map(o => o[2]), ['', ''], '只認拒絕那一項')
  const { m, calls, btns } = draw(cur({ options_full: full, tells_after: [3] }))
  try {
    assert.equal(btns[1].disabled, false)
    btns[1].click()
    assert.deepEqual(calls, [['press', 3]])
  } finally { m.unmount() }
})

test('#6449 沒帶這兩欄、格式不對、跟能按的撞號、一項都不能按：畫面跟以前一樣', () => {
  const before = [[1, false, ''], [2, false, '']]
  for (const o of [{}, { options_typed: null, tells_after: null }, { options_typed: 'x', tells_after: 3 }, { options_typed: [null, { n: 0, label: 'a' }, { n: 'x', label: 'a' }, { n: 4 }, { n: 5, label: '' }, { n: 2, label: 'Type' }] }]) {
    assert.deepEqual(brief(cur(o)), before, JSON.stringify(o))
  }
  assert.deepEqual(optionsView(cur({ options_full: undefined, options_typed: TYPED })), [])
})

test('#6449 有 AI 解讀的框：能按的照樣有解讀，要打字的那一項寫的還是為什麼不能按', () => {
  const c = cur({ options_typed: TYPED, reading: { plain: '它在問資料庫', options: [{ n: 1, plain: '跟後台一樣' }, { n: 2, plain: '不用另外裝' }] } })
  const { m, btns } = draw(c)
  try {
    assert.deepEqual(btns.map(b => b.querySelector('small')?.textContent), ['跟後台一樣', '不用另外裝', t('ask.typed_there')])
    assert.deepEqual(btns.map(b => b.disabled), [false, false, true])
  } finally { m.unmount() }
})
