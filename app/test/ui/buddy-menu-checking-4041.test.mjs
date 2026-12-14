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

let held = null
const answers = {
  startup_info: () => ({ node: 'self', version: 'test' }),
  partner_console_query: () => ({ can_toggle: true, visible: false }),
  model_switch_query: () => ({ ok: true, canSwitch: true, idle: true, model: null, pid: 7, sessionId: 's-1' }),
}
globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => {
  if (held && held.cmd === cmd && held.id === args?.req?.partner_id) return held.promise
  return answers[cmd]?.() ?? null
} } }

const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { info } = await import('../../ui/pages/list/startup-prefs.mjs')
const { withActivity } = await import('../../ui/lib/roster/activity.mjs')

const roster = Vue.ref(['甲', '乙'].map(name => ({ id: `p-${name}`, partnerId: `p-${name}`, nick: name, agent: name, engine: 'claude', status: 'online' })))
const row = id => withActivity(roster.value.map(f => ({ ...f, node: info.node })), new Map()).find(f => f.id === id)
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
const open = async id => { await menu.openBuddyMenu(row(id), { clientX: 1, clientY: 1 }); await settle() }

test('#4041 名單右鍵：查完就照結果啟用「切換模型」和「背景／前台切換」，不停在「檢查中…」', async () => {
  await open('p-甲')
  assert.equal(menu.buddyModel.state, 'ready')
  assert.equal(menu.buddySlots.value.window.ok, true, menu.buddySlots.value.window.reason)
  assert.equal(menu.buddySlots.value.model.ok, true, menu.buddySlots.value.model.reason)
  assert.equal(menu.buddySubEnabled.value, true)
  menu.closeBuddyMenu()
})

test('#4041 查到之前就換開別人的選單：舊的查詢結果不套到新選單上', async () => {
  let release
  held = { cmd: 'model_switch_query', id: 'p-甲', promise: new Promise(r => { release = r }) }
  await open('p-甲')
  await open('p-乙')
  assert.equal(menu.buddyModel.state, 'ready')
  release({ ok: true, canSwitch: false, reason: '甲的結果' })
  await settle()
  assert.equal(menu.buddyModel.state, 'ready')
  assert.equal(menu.buddyModel.reason, '')
  menu.closeBuddyMenu()
  held = null
})

test('#4041 主控台還沒查到就換開別人的選單：舊的結果不蓋掉新選單的「背景／前台切換」', async () => {
  let release
  held = { cmd: 'partner_console_query', id: 'p-甲', promise: new Promise(r => { release = r }) }
  const late = open('p-甲')
  await settle()
  await open('p-乙')
  assert.equal(menu.buddySlots.value.window.ok, true, menu.buddySlots.value.window.reason)
  release({ can_toggle: false })
  await late
  assert.equal(menu.buddySlots.value.window.ok, true, menu.buddySlots.value.window.reason)
  menu.closeBuddyMenu()
  held = null
})
