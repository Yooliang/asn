import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const calls = []
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout
const intervals = []
globalThis.setInterval = (fn, ms) => { intervals.push([fn, ms]); const t = realSetInterval(fn, ms); t.unref?.(); return t }
globalThis.setTimeout = (fn, ms, ...a) => { const t = realSetTimeout(fn, ms, ...a); t.unref?.(); return t }
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
globalThis.AsnAndroid = {}
globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => { calls.push([cmd, args ?? null]); return cmd === 'startup_info' ? { node: 'self', version: 'test' } : null } } }

const ops = await import('../../ui/pages/list/ops-transport.mjs')
const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { info } = await import('../../ui/pages/list/startup-prefs.mjs')
const { launchPending, launchNotice } = await import('../../ui/pages/list/launch-state.mjs')
const { LAUNCH_TRACK_POLL_MS } = await import('../../ui/lib/launch/launcher-poll.mjs')

test('#3185 手機外殼：夥伴主控台與提醒沒有傳輸，載入選單、開選單不丟錯也不送電腦指令', async () => {
  assert.equal(ops.partnerConsoleApi, undefined)
  assert.equal(ops.partnerNoticeApi, undefined)
  assert.equal(typeof menu.openBuddyMenu, 'function')
  assert.equal(typeof menu.toggleBuddyConsole, 'function')
  const friend = { id: 'a', nick: 'a', node: info.node, agent: 'a' }
  await menu.openBuddyMenu(friend, { clientX: 1, clientY: 1 })
  await menu.toggleBuddyConsole()
  menu.closeBuddyMenu()
  const names = calls.map(c => c[0])
  assert.ok(!names.includes('partner_console_query'), names.join())
  assert.ok(!names.includes('partner_console_set'), names.join())
  assert.ok(!names.includes('partner_notices_active'), names.join())
  assert.ok(!names.includes('partner_notices'), names.join())
})

test('#3185 手機外殼：背景啟動逾時走到切前台，提醒與主控台沒有傳輸也照走完，不丟錯', async () => {
  const poll = intervals.find(([fn, ms]) => ms === LAUNCH_TRACK_POLL_MS && String(fn).includes('pollLaunchResults'))?.[0]
  assert.equal(typeof poll, 'function')
  launchPending.value = [{ id: 'p1', node: info.node, agent: 'late', nick: 'late', pending: true, launchProfile: 'claude', launchDisplay: 'background', launchSince: 0 }]
  launchNotice.open = false
  calls.length = 0
  await poll()
  await new Promise(r => setImmediate(r))
  await new Promise(r => setImmediate(r))
  assert.equal(launchNotice.open, true, '走到切前台那一行之後才會跳提示')
  const names = calls.map(c => c[0])
  assert.ok(!names.some(n => /^partner_(console|notices)/.test(n)), names.join())
})
