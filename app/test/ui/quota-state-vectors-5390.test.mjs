import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { claudeQuotaOutFromRoster, quotaStateOf, rosterQuota } from '../../ui/lib/account/account-roster.mjs'
import { STALE_MS, FIVE_HOUR_STALE_MS } from '../../ui/lib/core/freshness.mjs'

const vectors = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/quota-state.json', import.meta.url), 'utf8'))
const now = Date.parse(vectors.now)
const entryOf = c => ({ vendor: c.vendor ?? 'claude', account: 'a@x.tw', plan: c.plan ?? '', windows: c.windows, nodes: [{ node: 'N', current: true }] })

test('#6353 額度判斷的共用案例：畫面端算出來的狀態、窗名、重置與讀取時間跟案例檔逐筆相同', () => {
  assert.ok(vectors.cases.length >= 25)
  for (const c of vectors.cases) {
    assert.deepEqual(quotaStateOf(entryOf(c), { now }), { state: c.state, window: c.window, resets_at: c.resets_at, read_at: c.read_at }, c.name)
  }
})

test('#5390 帳號頁畫的用完與太舊跟案例檔寫的一致，也跟同一份狀態對得上', () => {
  for (const c of vectors.cases) {
    const q = rosterQuota(entryOf(c), { now })
    assert.equal(q.exhausted, c.ui.exhausted, `${c.name}：exhausted`)
    assert.equal(q.stale, c.ui.stale, `${c.name}：stale`)
    assert.equal(q.exhausted, c.window !== null, `${c.name}：有報用完的窗才算用完`)
    if (c.state === 'ok') assert.equal(q.stale, false, `${c.name}：正常就不能是太舊`)
    if (c.state === 'stale') assert.equal(q.stale, true, `${c.name}：太舊畫面也要標舊`)
  }
})

test('#6353 通知去處列問「還是不是用完」跟案例檔同一個答案', () => {
  for (const c of vectors.cases.filter(x => !x.vendor && x.windows.length)) {
    const r = claudeQuotaOutFromRoster({ accounts: [entryOf(c)] }, 'N', { since: 0, now })
    assert.equal(r === true, c.window !== null, c.name)
  }
})

test('#5390 案例檔裡的新鮮度邊界跟畫面端的門檻是同一組數字', () => {
  assert.equal(STALE_MS, 6 * 3600_000)
  assert.equal(FIVE_HOUR_STALE_MS, 30 * 60_000)
  const edge = vectors.cases.filter(c => /剛好讀了/.test(c.name))
  assert.equal(edge.length, 2)
})
