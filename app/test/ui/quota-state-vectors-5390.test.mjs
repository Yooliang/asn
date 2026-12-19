import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rosterQuota } from '../../ui/lib/account/account-roster.mjs'
import { STALE_MS, FIVE_HOUR_STALE_MS } from '../../ui/lib/core/freshness.mjs'

const vectors = JSON.parse(fs.readFileSync(new URL('../../../supabase/test/vectors/quota_state.json', import.meta.url), 'utf8'))
const now = Date.parse(vectors.now)

test('#5390 額度判斷的共用案例：畫面端的用完與太舊跟案例檔寫的一致', () => {
  assert.ok(vectors.cases.length >= 10)
  for (const c of vectors.cases) {
    const q = rosterQuota({ vendor: 'claude', plan: '', windows: c.windows, nodes: [{ node: 'N', current: true }] }, { now })
    assert.equal(q.exhausted, c.ui.exhausted, `${c.name}：exhausted`)
    assert.equal(q.stale, c.ui.stale, `${c.name}：stale`)
  }
})

test('#5390 案例檔裡的新鮮度邊界跟畫面端的門檻是同一組數字', () => {
  assert.equal(STALE_MS, 6 * 3600_000)
  assert.equal(FIVE_HOUR_STALE_MS, 30 * 60_000)
  const edge = vectors.cases.filter(c => /剛好讀了/.test(c.name))
  assert.equal(edge.length, 2)
})
