import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rosterQuota } from '../../ui/lib/account/account-roster.mjs'

const NOW = Date.parse('2026-10-29T12:00:00Z')
const H = 3600_000, D = 24 * H
const iso = ms => new Date(ms).toISOString()
const W = 'bbbbbbbb-0000-4000-8000-000000000002'
const nodeLabel = n => (n === W ? '工作機' : '未命名設備')
const win = (name, left, readAgo) => ({ name, left_pct: left, resets_at: null, read_at: iso(NOW - readAgo), read_node: W })
const entry = (o = {}) => ({ vendor: 'claude', account: 'a@x.test', plan: 'max', windows: [win('weekly', 72, 3 * H)], seen_at: iso(NOW - H), seen_node: W, nodes: [{ node: W, current: true, reported_at: iso(NOW - H) }], ...o })

test('muse 比照 minimax：nodes 空也不判「沒有設備在回報」', () => {
  const q = rosterQuota(entry({ vendor: 'muse', nodes: [], windows: [win('weekly', 72, 3 * D)] }), { nodeLabel, now: NOW })
  assert.equal(q.gone, false)
  assert.equal(q.meta, '3 天前・工作機')
  assert.equal(q.ageLabel, '3 天前')
})
