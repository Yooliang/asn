import test from 'node:test'
import assert from 'node:assert/strict'
import * as fresh from '../../ui/lib/core/freshness.mjs'
import { STALE_MS } from '../../ui/lib/account/account-quota.mjs'
import { REPORT_FRESH_MS } from '../../ui/lib/device/device-state.mjs'
import { USAGE_STALE_MS } from '../../ui/lib/usage/usage-model.mjs'

test('#2161 前端新鮮度常數的數值固定（收口不改數字）', () => {
  assert.deepEqual({ ...fresh }, {
    STALE_MS: 21_600_000,
    FIVE_HOUR_STALE_MS: 1_800_000,
    REPORT_FRESH_MS: 900_000,
    USAGE_STALE_MS: 1_800_000,
  })
})

test('#2161 舊位置的匯出就是 freshness.mjs 那一份', () => {
  assert.equal(STALE_MS, fresh.STALE_MS)
  assert.equal(REPORT_FRESH_MS, fresh.REPORT_FRESH_MS)
  assert.equal(USAGE_STALE_MS, fresh.USAGE_STALE_MS)
})
