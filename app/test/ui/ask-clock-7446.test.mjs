import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeList as permList } from '../../ui/lib/notice/perm-ask.mjs'
import { normalizeList as termList } from '../../ui/lib/term/term-ask.mjs'

const ID = '11111111-2222-3333-4444-555555555555'
const SERVER = Date.parse('2026-12-24T16:00:00Z')
const iso = s => new Date(SERVER + s * 1000).toISOString()
const perm = (left, extra = {}) => ({ id: ID, node: 'w', partner_id: 'p_' + '1'.repeat(20), window_name: '小乙', prompt_text: 'Do you want?', complete: true, options: [{ n: 1, label: 'Yes' }], body_hash: 'a'.repeat(64), expires_at: iso(left), ...extra })
const term = (left, extra = {}) => ({ id: ID, node: 'w', kind: 'send', term_id: '4', folder_label: 'x', preview: 'ls', enter: true, options: [], body_hash: 'a'.repeat(64), expires_at: iso(left), ...extra })

for (const min of [0, 11, 300, -30]) {
  const here = SERVER + min * 60_000
  test(`這台的時間差 ${min} 分鐘：後台說還剩幾秒，兩種框就留多久`, () => {
    const [p] = permList({ requests: [perm(600, { seconds_left: 600 })] }, () => '', here)
    assert.equal(p.until, here + 600_000)
    const [t] = termList({ requests: [term(100, { seconds_left: 100 })] }, () => '', here)
    assert.equal(t.secondsLeft, 100)
    assert.deepEqual(permList({ requests: [perm(0, { seconds_left: 0 })] }, () => '', here), [])
    assert.deepEqual(termList({ requests: [term(0, { seconds_left: 0 })] }, () => '', here), [])
  })
}

test('舊後台沒有回還剩幾秒：照舊比到期時刻', () => {
  assert.equal(permList({ requests: [perm(600)] }, () => '', SERVER)[0].until, SERVER + 600_000)
  assert.equal(termList({ requests: [term(100)] }, () => '', SERVER)[0].secondsLeft, 100)
  assert.deepEqual(permList({ requests: [perm(600)] }, () => '', SERVER + 601_000), [])
  assert.deepEqual(termList({ requests: [term(100)] }, () => '', SERVER + 101_000), [])
})
