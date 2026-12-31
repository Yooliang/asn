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
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.__TAURI__ = {
  core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const { core, pane, ui, win: viewWin } = await import('../../ui/pages/list/core-roster.mjs')

test('#3186 m3 真的建出清單頁的 core：窄版回前景那支有接上，取得焦點會補正在看那段', async () => {
  const calls = []
  core.markRead = id => calls.push(['markRead', id])
  core.syncHistory = async id => calls.push(['syncHistory', id])
  core.syncReads = async () => calls.push(['syncReads'])
  ui.mode = 'merged'
  ui.tabs = ['n1/demo']
  ui.active = 'n1/demo'
  pane.showList = false
  viewWin.width = 390
  await Vue.nextTick()
  calls.length = 0
  win.dispatchEvent(new win.Event('focus'))
  await new Promise(r => setImmediate(r))
  assert.deepEqual(calls, [['markRead', 'n1/demo'], ['markRead', 'n1/demo'], ['syncHistory', 'n1/demo'], ['syncReads']])
})
