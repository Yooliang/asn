import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resetWhen } from '../../ui/lib/account/account-quota.mjs'
import { rosterQuota } from '../../ui/lib/account/account-roster.mjs'

const at = (...d) => new Date(...d).toISOString()
const NOW = new Date(2026, 11, 24, 15, 53).getTime()

test('#7364 重置那天在 7 天以後：寫月日與時刻，跨年也一樣', () => {
  assert.equal(resetWhen(at(2027, 0, 13, 15, 53), NOW), '1/13 15:53 重置')
  assert.equal(resetWhen(at(2026, 11, 31, 15, 53), NOW), '12/31 15:53 重置')
  assert.equal(resetWhen(at(2026, 11, 31, 0, 0), NOW), '12/31 00:00 重置')
})

test('#7364 7 天以內照舊寫星期幾；一天以內照舊寫還有多久', () => {
  assert.equal(resetWhen(at(2026, 11, 30, 23, 59), NOW), '週三 23:59 重置')
  assert.equal(resetWhen(at(2026, 11, 25, 16, 0), NOW), '週五 16:00 重置')
  assert.equal(resetWhen(at(2026, 11, 25, 15, 0), NOW), '約 23 小時後重置')
})

test('#7364 帳號頁：Codex 30 天的額度寫日期，每週的照舊寫星期幾', () => {
  const read_at = at(2026, 11, 24, 15, 50)
  const barOf = (name, resets_at) => rosterQuota({ vendor: 'codex', windows: [{ name, left_pct: 12, resets_at, read_at, read_node: 'W' }], nodes: [{ node: 'W', current: true }] }, { now: NOW }).bars.map(b => [b.label, b.reset])
  assert.deepEqual(barOf('w43200', at(2027, 0, 13, 15, 53)), [['30 天', '1/13 15:53 重置']])
  assert.deepEqual(barOf('weekly', at(2026, 11, 27, 9, 0)), [['每週', '週日 09:00 重置']])
})
