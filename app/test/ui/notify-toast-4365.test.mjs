import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { createNotify, registerSink } from '../../ui/lib/notice/notify.mjs'
import { toastSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { notifyToast, notifyLaunchOk } from '../../ui/lib/notice/toast-notify.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const look = { hue: 10, dp: '甲', av: null }
const friend = { id: 'M1/p1', nick: '甲', status: 'busy' }

function capture(opts) {
  const calls = []
  const off = registerSink('F', toastSink({ showToast: async t => { calls.push(t) } }, opts))
  return { calls, off }
}

test('#4365 右下角小視窗：每一種事件照訊息表出標題與內容，對話鍵與外觀欄位原樣帶過去', () => {
  const { calls, off } = capture()
  try {
    const events = [
      { kind: 'msg', friend, line: '在嗎' },
      { kind: 'nudge', friend },
      { kind: 'login', friend },
      { kind: 'login', friend, others: 29 },
      { kind: 'context', friend, pct: 92 },
      { kind: 'msg', friend, digest: true, count: 5 },
    ]
    for (const n of events) assert.deepEqual(notifyToast(n, look).shown, ['F'], n.kind)
    assert.deepEqual(calls.map(c => [c.title, c.line]), [['甲', '在嗎'], ['甲', '傳送了一個震動'], ['甲', '已經登入'], ['甲', '和另外 29 位夥伴已經登入'], ['甲', '甲 的上下文已用 92%，快要壓縮了'], ['甲', '收到 5 封你不在時代收的信']])
    assert.deepEqual(calls[0], { cid: 'M1/p1', status: 'busy', hue: 10, dp: '甲', av: null, title: '甲', line: '在嗎' })
    notifyLaunchOk('小格', 'Gemini 4', { cid: '', status: 'online', hue: 1, dp: '小', av: null })
    assert.deepEqual([calls.at(-1).title, calls.at(-1).line, calls.at(-1).cid], ['「小格」在那台開好了', '型號：Gemini 4', ''])
  } finally { off() }
})

test('#4365 右下角小視窗：設定關掉就不跳；開不起來只寫 log，不往外丟', async () => {
  const closed = capture({ isOn: () => false })
  try {
    assert.deepEqual(notifyToast({ kind: 'login', friend }, look).shown, [])
    assert.equal(closed.calls.length, 0)
  } finally { closed.off() }
  const logs = []
  const msg = { title: 't', text: 'x' }
  const log = (...a) => logs.push(a.join(' '))
  toastSink({ showToast: () => Promise.reject(new Error('開窗失敗')) }, { log }).show(msg, {})
  toastSink({ showToast: () => { throw new Error('沒有這個指令') } }, { log }).show(msg, {})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(logs.length, 2)
  assert.match(logs.join('\n'), /開窗失敗[\s\S]*沒有這個指令|沒有這個指令[\s\S]*開窗失敗/)
})

test('#4365 右下角小視窗：清單頁有註冊出口、新通知走 notify', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /registerSink\('F', toastSink\(windowApi, \{ isOn: \(\) => caps\.desktopToast && notifyPrefs\.value\.toast !== false \}\)\)/)
  assert.match(list, /if \(plan\.toast \|\| \(n\.kind === 'context' && caps\.desktopToast\)\) notifyToast\(n,[^\n]*\{ recordOnly: !plan\.toast \}\)/)
})

test('#4365 右下角小視窗：只有「上下文快滿」同時進通知分頁', () => {
  const written = []
  const r = createNotify({ sinks: { F: { show: () => {} }, D: { write: e => written.push(e.key) } }, log: () => {} })
  r.notify('context_near_full', { peer: '甲', pct: 92 })
  r.notify('new_msg', { peer: '甲', line: '在嗎' })
  r.notify('login_ok', { peer: '甲' })
  assert.deepEqual(written, ['context_near_full'])
})

test('#4365 右下角小視窗：表上的秒數和外殼自動關閉的時間一致', () => {
  const rust = fs.readFileSync(path.join(APP, 'src-tauri/src/shell/wins.rs'), 'utf8')
  const ms = Number(rust.match(/const TOAST_MS: u64 = (\d+);/)?.[1])
  const rows = MESSAGES.filter(r => r.place.includes('F'))
  assert.deepEqual(rows.map(r => r.key).sort(), ['context_near_full', 'digest_msgs', 'launch_ok', 'login_many', 'login_ok', 'new_msg', 'nudge_in_toast'])
  for (const r of rows) assert.equal(r.seconds * 1000, ms, r.key)
})

const kinds = () => fs.readFileSync(path.join(APP, '../docs/通知種類.md'), 'utf8').split(/\r?\n/)
  .filter(line => /^\| `[a-z_]{1,30}` \|/.test(line))
  .map(line => line.split('|').slice(1, -1).map(c => c.trim()))
  .map(c => ({ code: c[0].slice(1, -1), status: c[4], push: c[5], priority: c[6], adjustable: c[8] }))

test('#4365 後台通知登記：表一每個使用中或尚未啟用的代碼在訊息表剛好一列，只由後台寄的列分數、層級、可調和表一一致，尚未啟用的有標出來', () => {
  const registered = kinds().filter(k => k.status === '使用中' || k.status === '尚未啟用')
  assert.ok(registered.length >= 22, `表一只讀到 ${registered.length} 種`)
  for (const k of registered) assert.equal(MESSAGES.filter(m => m.backend === k.code).length, 1, k.code)
  for (const m of MESSAGES.filter(r => r.remote)) {
    const k = registered.find(u => u.code === m.backend)
    assert.ok(k, `${m.key} 不是表一使用中或尚未啟用的代碼`)
    assert.equal(m.priority, Number(k.priority), m.key)
    assert.equal(m.level, k.push === '跳鎖屏' ? 'warn' : 'info', m.key)
    assert.equal(m.adjustable ? '是' : '否', k.adjustable, m.key)
    assert.equal(m.when.includes('尚未啟用'), k.status === '尚未啟用', `${m.key} 的何時出現要照表一標尚未啟用`)
  }
})

test('#4365 後台通知登記：本機不能寄只由後台寄的那幾種', () => {
  const logs = [], written = []
  const r = createNotify({ sinks: { D: { write: e => written.push(e) } }, log: (...a) => logs.push(a.join(' ')) })
  assert.deepEqual(r.notify('login'), { ok: false, why: 'remote' })
  assert.equal(written.length, 0)
  assert.equal(logs.length, 1)
})
