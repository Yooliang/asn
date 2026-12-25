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

test('#3185 手機外殼：提醒沒有傳輸，載入選單、開選單不丟錯也不送電腦指令', async () => {
  assert.equal(ops.partnerNoticeApi, undefined)
  assert.equal(typeof menu.openBuddyMenu, 'function')
  const friend = { id: 'a', nick: 'a', node: info.node, agent: 'a' }
  await menu.openBuddyMenu(friend, { clientX: 1, clientY: 1 })
  menu.closeBuddyMenu()
  const names = calls.map(c => c[0])
  assert.ok(!names.some(n => /^partner_(console|notices)/.test(n)), names.join())
})

test('#3185 手機外殼：開在終端服務的逾時提示，提醒沒有傳輸也照走完，不丟錯', async () => {
  const poll = intervals.find(([fn, ms]) => ms === LAUNCH_TRACK_POLL_MS && String(fn).includes('pollLaunchResults'))?.[0]
  assert.equal(typeof poll, 'function')
  launchPending.value = [{ id: 'p1', node: info.node, agent: 'late', nick: 'late', pending: true, launchProfile: 'claude', launchInTermService: true, launchSince: 0 }]
  launchNotice.open = false
  calls.length = 0
  await poll()
  await new Promise(r => setImmediate(r))
  await new Promise(r => setImmediate(r))
  assert.equal(launchNotice.open, true, '開在終端服務、一直沒上線要跳提示')
  const names = calls.map(c => c[0])
  assert.ok(!names.some(n => /^partner_(console|notices)/.test(n)), names.join())
})

test('#7067 名單上方「＋」選單按 Esc 會關，焦點回到「＋」；沒開時按 Esc、開著按別的鍵都不動', async () => {
  const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
  const plus = win.document.createElement('button')
  win.document.body.appendChild(plus)
  await menu.openLaunchPicker({ currentTarget: plus })
  assert.equal(dlg.launchPicker.value, true)
  dlg.launchPickerKey({ key: 'Tab' })
  assert.equal(dlg.launchPicker.value, true)
  assert.ok(win.document.activeElement !== plus)
  dlg.launchPickerKey({ key: 'Escape' })
  assert.equal(dlg.launchPicker.value, false)
  assert.ok(win.document.activeElement === plus)
  plus.blur()
  dlg.launchPickerKey({ key: 'Escape' })
  assert.ok(win.document.activeElement !== plus)
  const wired = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
  const row = wired.split('\n').find(l => l.includes("addEventListener('keydown'") && l.includes('launchPickerKey(e)'))
  assert.match(row ?? '', /deviceMenu\.value\) closeDeviceMenu\(\)/)
})
