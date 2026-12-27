import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { FIRST_READ_MS, createTrayNotes, trayQuotaLines } from '../../ui/lib/account/tray-notes.mjs'

const NOW = Date.parse('2026-12-27T06:00:00Z'), MIN = 60_000, H = 60 * MIN
const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
const win = (name, left_pct, resetIn, readAgo = MIN) => ({ name, left_pct, resets_at: iso(NOW + resetIn), read_at: iso(NOW - readAgo) })
const claude = (windows, more = {}) => ({ vendor: 'claude', email: 'a@x.test', plan: 'max', current: true, windows, ...more })
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }

test('系統匣提示：每家使用中的帳號一行，寫剩幾成', () => {
  assert.deepEqual(trayQuotaLines([
    claude([win('five_hour', 42, 3 * H), win('weekly', 80, 60 * H)]),
    { vendor: 'codex', email: 'c@x.test', current: true, windows: [win('weekly', 61, 60 * H)] },
  ], NOW), ['Claude：5 小時剩 42%、每週剩 80%', 'Codex：每週剩 61%'])
})

test('系統匣提示：快用完的那一條才寫多久後重置', () => {
  assert.deepEqual(trayQuotaLines([claude([win('five_hour', 8, 95 * MIN), win('weekly', 80, 60 * H)])], NOW),
    ['Claude：5 小時剩 8%（約 1 小時 35 分後重置）、每週剩 80%'])
})

test('系統匣提示：沒在用的帳號、沒有額度、太舊、已過重置時間的都不寫，不拿舊數字充數', () => {
  assert.deepEqual(trayQuotaLines([claude([win('weekly', 80, 60 * H)], { current: false })], NOW), [])
  assert.deepEqual(trayQuotaLines([{ vendor: 'grok', email: 'g@x.test', plan: '', current: true }], NOW), [])
  assert.deepEqual(trayQuotaLines([claude([win('five_hour', 42, 3 * H, 31 * MIN), win('weekly', 80, 60 * H)])], NOW), [])
  assert.deepEqual(trayQuotaLines([claude([win('five_hour', 3, -MIN), win('weekly', 80, 60 * H)])], NOW), ['Claude：每週剩 80%'])
  assert.deepEqual(trayQuotaLines([claude([win('five_hour', 3, -MIN)])], NOW), [])
  for (const bad of [null, undefined, {}, 'x', [null, {}]]) assert.deepEqual(trayQuotaLines(bad, NOW), [])
})

function mount({ localQuota }) {
  const sent = [], logs = [], timers = []
  const quotaState = Vue.ref({}), waiting = Vue.ref(0)
  const notes = createTrayNotes({
    watch: Vue.watch, ref: Vue.ref, waiting: () => waiting.value, changed: () => quotaState.value,
    api: { localQuota, setNotes: async (...a) => { sent.push(a) } },
    later: (run, ms) => timers.push([run, ms]), log: (...a) => logs.push(a.join(' ')),
  })
  return { notes, sent, logs, timers, quotaState, waiting }
}
const live = pct => { const at = Date.now(); return [{ vendor: 'claude', email: 'a@x.test', current: true, windows: [{ name: 'weekly', left_pct: pct, resets_at: iso(at + 60 * H), read_at: iso(at) }] }] }

test('系統匣提示：額度重讀後跟著更新，內容沒變不重送；開機一分鐘後補讀一次', async () => {
  let pct = 80, reads = 0
  const m = mount({ localQuota: async () => { reads++; return live(pct) } })
  await settle()
  assert.deepEqual(m.sent, [[0, ['Claude：每週剩 80%']]])
  m.quotaState.value = {}
  await settle()
  assert.equal(reads, 2)
  assert.equal(m.sent.length, 1)
  pct = 60
  m.quotaState.value = {}
  await settle()
  assert.deepEqual(m.sent.at(-1), [0, ['Claude：每週剩 60%']])
  assert.deepEqual(m.timers.map(t => t[1]), [FIRST_READ_MS])
  m.timers[0][0]()
  await settle()
  assert.equal(reads, 4)
})

test('系統匣提示：有夥伴等待選擇、選完了，人數都跟著變', async () => {
  const m = mount({ localQuota: async () => [] })
  await settle()
  assert.deepEqual(m.sent, [])
  m.waiting.value = 2
  await settle()
  m.waiting.value = 0
  await settle()
  assert.deepEqual(m.sent, [[2, []], [0, []]])
})

test('系統匣提示：讀不到就把舊數字拿掉並記一行', async () => {
  let fail = false
  const m = mount({ localQuota: async () => { if (fail) throw new Error('讀檔失敗'); return live(80) } })
  await settle()
  fail = true
  m.quotaState.value = {}
  await settle()
  assert.deepEqual(m.sent.at(-1), [0, []])
  assert.ok(m.logs.some(l => l.includes('讀檔失敗')))
})

test('系統匣提示接線：只有電腦版掛，讀這台自己的額度，不打後台', () => {
  const page = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
  assert.match(page, /if \(caps\.tray && !info\.shot\) createTrayNotes\(/)
  const rust = fs.readFileSync(new URL('../../src-tauri/src/lib/relay_cmds.rs', import.meta.url), 'utf8')
  const body = rust.slice(rust.indexOf('async fn acct_local_quota'), rust.indexOf('async fn acct_local_quota') + 700)
  assert.ok(body.includes('spawn_blocking') && !/relay_of|\.api\(|signing_token/.test(body))
})
