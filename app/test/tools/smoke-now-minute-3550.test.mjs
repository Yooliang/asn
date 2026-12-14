import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SMOKE_NOW, smokeNowFrom } from '../smoke/smoke-fixtures.mjs'

const MINUTE = 60_000
const SAFE_SECONDS = 5
const PAGE_BUDGET_MS = 55_000
const BASE_MINUTE = Date.UTC(2026, 11, 12, 15, 38, 0)

const realTimes = []
for (let s = 0; s < 60; s++) for (const ms of [0, 1, 500, 999]) realTimes.push(BASE_MINUTE + s * 1000 + ms)

test('#3550 不管啟動在第幾秒，假時鐘起點都在整分之後 5 秒內', () => {
  for (const real of realTimes) {
    const start = new Date(smokeNowFrom(real))
    assert.ok(start.getUTCSeconds() <= SAFE_SECONDS, `真時間 ${new Date(real).toISOString()} 起點秒數 ${start.getUTCSeconds()}`)
    assert.equal(start.getUTCMilliseconds(), 0)
  }
})

test('#3550 起點與啟動那一刻在同一分鐘，不會跳到別的分鐘', () => {
  for (const real of realTimes) {
    assert.equal(Math.floor(smokeNowFrom(real) / MINUTE), Math.floor(real / MINUTE), `真時間 ${new Date(real).toISOString()}`)
  }
})

test('#3550 啟動在秒數 58、59、0、1 時，一頁走 55 秒內都不跨分鐘', () => {
  for (const second of [58, 59, 0, 1]) {
    const start = smokeNowFrom(BASE_MINUTE + second * 1000)
    assert.equal(Math.floor((start + PAGE_BUDGET_MS - 1) / MINUTE), Math.floor(start / MINUTE), `啟動秒數 ${second}`)
  }
})

test('#3550 匯出的 SMOKE_NOW 是用這個函式算的，且離真的現在不超過一分鐘', () => {
  assert.equal(new Date(SMOKE_NOW).getUTCSeconds(), SAFE_SECONDS)
  assert.ok(Math.abs(SMOKE_NOW - Date.now()) < MINUTE)
  assert.equal(SMOKE_NOW, smokeNowFrom(SMOKE_NOW))
})
