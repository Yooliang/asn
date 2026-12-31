import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { calcFailText, mergeLocalUsage, usageView } from '../../ui/lib/usage/usage-model.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'

const REMOTE = '要在這位夥伴所在的電腦上才能校準'
const CLOSED = '夥伴關著，開起來才能校準'
const NOW = Date.parse('2026-12-24T12:00:00Z')
const synced = (o = {}) => usageOf({ here: 1_000_000, before: 46_000_000, total: 47_000_000, compact: 1, compact_limit: 3, age_s: 60, device: '工作機', since_at: '2026-12-20T06:00:00Z', since_total: 1_000_000, ...o })
const local = (o = {}) => ({ total: 60_000_000, here: 14_000_000, before: 46_000_000, sub: 0, cache_read: 0, age_s: 1, kept_old: false, ...o })
const friend = (o = {}) => ({ id: 'M1/p1', engine: 'claude', status: 'idle', contextPct: 62, usage: synced(), ...o })
const recalcOf = (f, opts) => usageView(f, { now: NOW, ...opts }).recalc

test('#7363 夥伴關著：校準數字變灰，旁邊與按下去說同一句；資料很舊那一句還在', () => {
  const r = recalcOf(friend({ status: 'offline' }))
  assert.deepEqual([r.disabled, r.blocked, r.notes, r.hint], [true, true, [CLOSED], { kind: 'ok', text: CLOSED }])
  const old = recalcOf(friend({ status: 'offline', usage: synced({ age_s: 7200 }) }))
  assert.deepEqual(old.notes, ['資料是 2 小時前的（工作機）', CLOSED])
})

test('#7363 開著的照舊能按；在別台的不管開著關著都先說要到那台電腦上', () => {
  for (const status of ['idle', 'busy']) assert.equal(recalcOf(friend({ status })).disabled, false)
  for (const status of ['idle', 'offline']) assert.deepEqual(recalcOf(friend({ status }), { isLocal: false }).notes, [REMOTE])
})

test('#7363 按下去才發現關掉了：說夥伴關著；真的找不到對話檔照舊說找不到記錄', () => {
  const gone = fs.readFileSync(new URL('../../src-tauri/src/lib/live_partner.rs', import.meta.url), 'utf8').match(/const GONE: &str = "([^"]+)"/)?.[1]
  assert.ok(gone, '電腦端找不到「這位夥伴已經關閉」那一句了')
  assert.equal(calcFailText(gone), CLOSED)
  assert.equal(calcFailText('找不到這個視窗的對話記錄檔'), '找不到這位夥伴的對話記錄')
})

test('#7363 按過重新起算：本機比後台多多少，條上與「自 … 起」就跟著多多少', () => {
  const u = mergeLocalUsage(synced(), local())
  assert.equal(u.sinceTotal, 14_000_000)
  const t = usageView(friend({ usage: u }), { now: NOW }).tokens
  assert.equal(t.text, '1,400 萬')
  assert.deepEqual(t.rows.slice(0, 2).map(r => r.value), ['1,400 萬', '6,000 萬'])
})

test('#7363 本機沒有比較多就不動；沒按過重新起算、後台沒給合計都不憑空生出數字', () => {
  assert.equal(mergeLocalUsage(synced(), local({ total: 46_500_000, here: 500_000 })).sinceTotal, 1_000_000)
  assert.equal(mergeLocalUsage(synced({ since_at: null, since_total: null }), local()).sinceTotal, null)
  assert.equal(mergeLocalUsage(null, local()).sinceTotal, null)
  assert.equal(mergeLocalUsage({ ...synced(), tokens: null }, local()).sinceTotal, 1_000_000)
})
