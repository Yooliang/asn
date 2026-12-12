import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout
globalThis.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); t.unref?.(); return t }
globalThis.setTimeout = (fn, ms, ...a) => { const t = realSetTimeout(fn, ms, ...a); t.unref?.(); return t }
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.__TAURI__ = { core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : /^partner_ops?$/.test(cmd) ? new Promise(() => {}) : null) } }

const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { currentResult, dismissResult } = await import('../../ui/lib/core/ui-kit.mjs')

const friend = { id: 'T/小書', node: 'T', agent: '小書', nick: '小書', status: 'online' }
const start = (open, op = 'close') => {
  dismissResult()
  menu.chatOpenFor.check = id => open === id
  Object.assign(menu.opDlg, { open: false, op, friend })
  menu.onOpRun({ op, input: {} })
}

test('#2425 P9 後半 名單列選單開始操作、那位的對話沒開著：右下角小視窗講一次第一句', () => {
  start('')
  try {
    const cur = currentResult()
    assert.equal(cur.kind, 'ok')
    assert.match(cur.text, /^小書：.+/)
    assert.equal(cur.text, menu.opNoteOf(friend.id).text)
  } finally { dismissResult() }
})

test('#2425 P9 後半 那位的對話正開著：不跳小視窗，進度只在底部那一條', () => {
  start(friend.id)
  try {
    assert.equal(currentResult().text, '')
    assert.match(menu.opNoteOf(friend.id).text, /^小書：/)
  } finally { dismissResult() }
})

test('#2425 P9 後半 開著的是別位的對話：仍然講一次', () => {
  start('T/別人')
  try { assert.match(currentResult().text, /^小書：/) } finally { dismissResult() }
})

test('#2425 P9 後半 「對話開著」的判斷：要在對話頁、不是只開名單的窄版、而且正是那位', () => {
  const on = { view: 'chat', paneOnly: '', active: 'T/小書' }
  assert.equal(menu.chatOpenOf(on, 'T/小書'), true)
  assert.equal(menu.chatOpenOf({ ...on, paneOnly: 'chat' }, 'T/小書'), true)
  assert.equal(menu.chatOpenOf({ ...on, paneOnly: 'list' }, 'T/小書'), false)
  assert.equal(menu.chatOpenOf({ ...on, view: 'list' }, 'T/小書'), false)
  assert.equal(menu.chatOpenOf(on, 'T/別人'), false)
})

test('#2425 P9 後半 名單頁真的把判斷接給選單：list.js 設定 chatOpenFor.check，呼叫的是 chatOpenOf', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /chatOpenFor\.check = id => chatOpenOf\(\{ view: view\.value, paneOnly: paneOnly\.value, active: ui\.active \}, id\)/)
})
