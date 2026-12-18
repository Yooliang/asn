import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUST_EVENTS, shellEventNames } from '../../ui/lib/core/rust-events.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { bindShellEvents, onShellEvent, SHELL_HOOKS } from '../../ui/lib/mobile/shell-events.mjs'
import { androidBridge } from '../../ui/shells/android-bridge.mjs'
import { confirmViewer } from '../../ui/lib/mobile/mobile-confirm.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const files = (dir, re, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'node_modules') files(full, re, out) } else if (re.test(e.name)) out.push(full)
  }
  return out
}
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const kotlinHooks = () => new Set(files(path.join(root, 'src-tauri/gen/android'), /\.kt$/).flatMap(f => [...stripComments(fs.readFileSync(f, 'utf8')).matchAll(/window\.(__asn[A-Z][A-Za-z]+)/g)].map(m => m[1])))

test('外殼會叫的每個 window.__asnX 都登記在事件表，表上的每個也真的有外殼在叫', () => {
  const kt = kotlinHooks()
  const table = new Set(shellEventNames().map(n => RUST_EVENTS[n].hook))
  assert.ok(kt.size >= 5, '掃描規則要抓得到外殼的呼叫')
  assert.deepEqual([...kt].filter(h => !table.has(h)).sort(), [], '外殼叫了沒登記的事件')
  assert.deepEqual([...table].filter(h => !kt.has(h)).sort(), [], '表上有外殼沒在叫的事件')
  assert.deepEqual(Object.keys(SHELL_HOOKS).sort(), [...table].sort())
})

test('畫面程式只有 shell-events.mjs 掛外殼事件，其他檔不准直接碰 window.__asnX', () => {
  const allowed = new Set(['ui/lib/mobile/shell-events.mjs', 'ui/lib/core/rust-events.mjs'])
  const bad = files(path.join(root, 'ui'), /\.m?js$/)
    .map(f => path.relative(root, f).split(path.sep).join('/'))
    .filter(rel => !allowed.has(rel) && /__asn[A-Z]/.test(stripComments(fs.readFileSync(path.join(root, rel), 'utf8'))))
  assert.deepEqual(bad, [])
})

test('通話與聽寫同時訂閱外殼的通話事件，兩邊都收得到；一邊退訂不影響另一邊', () => {
  const win = { AsnAndroid: { vibrate() {}, callAvailable: () => true } }
  bindShellEvents(win, createEventHub())
  const b = androidBridge(win)
  const call = [], dictation = []
  const offCall = b.call.onEvent(e => call.push(e.t))
  b.call.onEvent(e => dictation.push(e.t))
  win.__asnCallEvent('{"t":"partial"}')
  offCall()
  win.__asnCallEvent('{"t":"result"}')
  assert.deepEqual(call, ['partial'])
  assert.deepEqual(dictation, ['partial', 'result'])
})

test('外殼送來看不懂的內容：記一行並丟掉，不會丟給訂閱者', () => {
  const win = {}, logs = []
  bindShellEvents(win, createEventHub(), { log: m => logs.push(m) })
  const got = []
  onShellEvent(win, 'shell:push', e => got.push(e))
  win.__asnPushEvent('不是 JSON')
  win.__asnPushEvent('123')
  win.__asnPushEvent('{"t":"refresh"}')
  assert.deepEqual(got, [{ t: 'refresh' }])
  assert.equal(logs.filter(m => m.includes('shell:push')).length, 2)
})

test('兩個本人確認同時在等，各自只收自己編號的結果', async () => {
  const pending = []
  const win = { AsnAndroid: { confirmViewer: id => pending.push(id) } }
  bindShellEvents(win, createEventHub())
  const a = confirmViewer(win, 1000)
  const b = confirmViewer(win, 1000)
  assert.equal(pending.length, 2)
  win.__asnConfirmViewer(pending[1], 'no_lock')
  win.__asnConfirmViewer(pending[0], 'ok')
  assert.deepEqual(await Promise.all([a, b]), ['ok', 'no_lock'])
})

test('同一個視窗只接一座事件中心；沒接上就訂閱不到，也不准訂閱非外殼事件', () => {
  const win = {}, logs = []
  const first = createEventHub()
  assert.equal(bindShellEvents(win, first, { log: m => logs.push(m) }), true)
  assert.equal(bindShellEvents(win, first, { log: m => logs.push(m) }), true)
  assert.equal(bindShellEvents(win, createEventHub(), { log: m => logs.push(m) }), false)
  assert.equal(logs.length, 1)
  assert.equal(onShellEvent({}, 'shell:fg', () => {}), null)
  assert.throws(() => onShellEvent(win, 'asn:state', () => {}), /不是外殼事件/)
  const fg = []
  onShellEvent(win, 'shell:fg', v => fg.push(v))
  win.__asnFgEvent(false); win.__asnFgEvent(true); win.__asnFgEvent('true')
  assert.deepEqual(fg, [false, true, false])
})
