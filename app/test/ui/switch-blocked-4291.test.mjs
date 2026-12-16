import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { accountDeviceRows, switchRowBlocked, SWITCH_BLOCK_TEXT, DEVICE_BLOCK_REASON } from '../../ui/lib/account/account-roster.mjs'
import { createSwitchTracker, switchResultOf, switchRowKey, SWITCH_RESULT_TEXT } from '../../ui/lib/account/switch-result.mjs'

const MAIL = 'z@example.test'
const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const dev = (key, over = {}, vendor = {}) => ({ key, label: key, self: false, hidden: false, removed: false, kind: '電腦', online: true, vendors: [{ key: 'claude', switchable: true, switchHint: '', accounts: [{ email: MAIL, current: false }, { email: 'o@example.test', current: true }], ...vendor }], ...over })
const rowsOf = devices => accountDeviceRows(devices, 'claude', MAIL, [])

test('#4291 第 22 項 目標在可切換清單：不擋', () => {
  assert.equal(switchRowBlocked(rowsOf([dev('W')]), 'W'), '')
})

test('#4291 第 22 項 目標不在清單、離線、手機、沒回報、只有一個帳號：各擋一次，原因是白話', () => {
  assert.equal(switchRowBlocked(rowsOf([dev('W')]), 'GONE'), SWITCH_BLOCK_TEXT.gone)
  assert.equal(switchRowBlocked(rowsOf([dev('W', { online: false })]), 'W'), SWITCH_BLOCK_TEXT.offline)
  assert.equal(switchRowBlocked(rowsOf([dev('P', { kind: '手機', phone: true })]), 'P'), DEVICE_BLOCK_REASON.phone)
  assert.equal(switchRowBlocked(rowsOf([dev('W', {}, { switchable: false, switchHint: 'ASN 尚未開啟' })]), 'W'), SWITCH_BLOCK_TEXT.offline)
  assert.equal(switchRowBlocked(rowsOf([dev('W', {}, { switchable: false, accounts: [{ email: MAIL, current: false }] })]), 'W'), DEVICE_BLOCK_REASON.single)
  assert.equal(switchRowBlocked(rowsOf([dev('W', {}, { accounts: [{ email: MAIL, current: true }] })]), 'W'), SWITCH_BLOCK_TEXT.current)
  assert.notEqual(switchRowBlocked(rowsOf([dev('W', {}, { accounts: [{ email: MAIL, current: false, loginFailed: true }] })]), 'W'), '')
  assert.equal(switchRowBlocked(undefined, 'W'), SWITCH_BLOCK_TEXT.gone)
})

test('#4291 第 22 項 被擋時不送出指令：那一列寫白話原因（紅字）、原文進記錄，之後還能再按', async () => {
  const state = {}, logs = []
  const timers = []
  const tr = createSwitchTracker({ state, log: (...a) => logs.push(a.join(' ')), sleep: async () => {}, setTimer: (fn, ms) => timers.push({ fn, ms }) })
  const key = switchRowKey('claude', MAIL, 'W')
  let sent = 0
  const reason = switchRowBlocked(rowsOf([dev('W', { online: false })]), 'W')
  const r = await tr.press({ key, label: 'W', blocked: reason, run: async () => { sent++; return { ok: true } } })
  assert.equal(sent, 0, '被擋就不送')
  assert.deepEqual({ phase: r.phase, text: r.text }, { phase: 'fail', text: SWITCH_RESULT_TEXT.fail(SWITCH_BLOCK_TEXT.offline) })
  assert.deepEqual(switchResultOf(state, key), { phase: 'fail', text: SWITCH_RESULT_TEXT.fail(SWITCH_BLOCK_TEXT.offline) })
  assert.ok(logs.some(l => l.includes('沒有送出') && l.includes(key)))
  timers[0].fn()
  assert.equal(state[key], undefined, '一陣子後自己消失')
  const ok = await tr.press({ key, label: 'W', blocked: '', run: async () => { sent++; return { ok: true } }, synced: () => true })
  assert.equal(sent, 1)
  assert.equal(ok.phase, 'ok')
})

test('#4291 第 22 項 清單頁的切換入口真的接上這一層，且手機與電腦走同一個函式', () => {
  const list = read('ui/pages/list/list.js')
  assert.ok(list.includes('switchRowBlocked(rowsNow(), node)'))
  assert.ok(list.includes('blocked: switchRowBlocked'))
  assert.ok(read('ui/lib/account/claude-accounts.mjs').includes('key: switchRowKey(vendor, email, node), label, blocked,'))
})
