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

test('#4041 名單右鍵：查完就照結果啟用「切換模型」，不停在「檢查中…」', async () => {
  await open('p-甲')
  assert.equal(menu.buddyModel.state, 'ready')
  assert.deepEqual(Object.keys(menu.buddySlots.value), ['model'], '右鍵沒有前台／背景那一列')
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

test('#7181 名單右鍵：雲端代理與 Codex 不列「切換模型」；別台的 Claude 與內建通道夥伴照舊列著', async () => {
  const F = (id, o) => ({ id, partnerId: id, nick: id, agent: id, node: info.node, engine: 'claude', status: 'online', ...o })
  for (const f of [F('codex', { engine: 'codex' }), F('codex-off', { engine: 'codex', status: 'offline' }), F('cloud', { cloudNode: true }), F('grok-cloud', { engine: 'grok', kind: 'grok' })]) {
    await menu.openBuddyMenu(f, { clientX: 1, clientY: 1 })
    await settle()
    assert.equal(menu.buddySlots.value, null, `${f.id} 不該有「切換模型」`)
    assert.deepEqual(menu.buddyMenuView.value.rows.map(r => r.key), ['archive'], `${f.id} 只剩封存`)
  }
  await menu.openBuddyMenu(F('remote', { node: 'other' }), { clientX: 1, clientY: 1 })
  await settle()
  assert.equal(menu.buddySlots.value.model.ok, false)
  await menu.openBuddyMenu(F('gemini', { engine: 'gemini' }), { clientX: 1, clientY: 1 })
  await settle()
  assert.equal(menu.buddyModelOp.value, true)
  assert.ok(menu.buddySlots.value, '內建通道的切換模型照舊')
  menu.closeBuddyMenu()
  assert.equal(menu.buddySlots.value, null, '選單收起來就沒有這一列')
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const rows = html.slice(html.indexOf('<template v-for="it in buddyMenuView.rows"'))
  assert.match(rows, /<li v-if="it\.key === 'model' && !buddyModelOp"[^>]*>\s*<button [^>]*:ref="setBuddyModelBtn"/, '「切換模型」那一列跟著選單清單裡的 model 顯示')
})

test('#8048 名單右鍵：別台的 Claude 夥伴走夥伴管理那條，不查這台；這台自己的照舊', async () => {
  const far = { ...row('p-甲'), node: 'W1' }
  await menu.openBuddyMenu(far, { clientX: 1, clientY: 1 }); await settle()
  assert.equal(menu.buddyModelOp.value, true)
  assert.equal(menu.buddyModel.show, false)
  assert.equal(menu.buddySlots.value.model.ok, false)
  assert.notEqual(menu.buddySlots.value.model.reason, '視窗在另一台電腦上')
  await menu.openBuddyMenu(row('p-甲'), { clientX: 1, clientY: 1 }); await settle()
  assert.equal(menu.buddyModelOp.value, false)
  menu.closeBuddyMenu()
})
