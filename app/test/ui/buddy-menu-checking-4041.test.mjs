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

const asked = []
const answers = {
  startup_info: () => ({ node: 'self', version: 'test' }),
}
globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => {
  asked.push([cmd, args])
  return answers[cmd]?.() ?? null
} } }

const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { info } = await import('../../ui/pages/list/startup-prefs.mjs')
const { withActivity } = await import('../../ui/lib/roster/activity.mjs')

const roster = Vue.ref(['甲', '乙'].map(name => ({ id: `p-${name}`, partnerId: `p-${name}`, nick: name, agent: name, engine: 'claude', status: 'online' })))
const row = id => withActivity(roster.value.map(f => ({ ...f, node: info.node })), new Map()).find(f => f.id === id)
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
const open = async id => { await menu.openBuddyMenu(row(id), { clientX: 1, clientY: 1 }); await settle() }

const queries = () => asked.filter(([cmd]) => cmd === 'model_switch_query')

test('#4041 #6994 名單右鍵：「切換模型」不等查詢，打開就按得到', async () => {
  await open('p-甲')
  assert.deepEqual(Object.keys(menu.buddySlots.value), ['model'], '右鍵沒有前台／背景那一列')
  assert.equal(menu.buddyModelItem.value.ok, true, menu.buddyModelItem.value.reason)
  assert.equal(queries().length, 0, '開選單不查，打開對話框才查')
  menu.closeBuddyMenu()
})

test('#6995 這台與別台電腦的 Claude 開同一個切換模型的對話框，別台的不叫本機指令；Gemini、pi 也是；Grok 開夥伴管理的對話框', async () => {
  const pickModel = async id => { await open(id); menu.openPartnerOp({ key: 'model', ok: true, reason: '' }) }
  const reset = () => { menu.modelPick.open = false; menu.opDlg.open = false }
  await pickModel('p-甲')
  assert.deepEqual([menu.modelPick.open, menu.modelPick.friend.id, menu.opDlg.open], [true, 'p-甲', false])
  reset()
  const near = menu.modelSwitcher.value
  menu.openPartnerOpFor({ ...row('p-乙'), node: 'elsewhere' }, 'model')
  assert.deepEqual([menu.modelPick.open, menu.opDlg.open], [true, false])
  assert.notEqual(menu.modelSwitcher.value, near)
  assert.equal(typeof menu.modelSwitcher.value.request, 'function')
  reset()
  for (const engine of ['gemini', 'pi']) {
    menu.openPartnerOpFor({ ...row('p-乙'), engine }, 'model')
    assert.deepEqual([menu.modelPick.open, menu.opDlg.open], [true, false], engine)
    reset()
  }
  for (const other of [{ engine: 'grok' }]) {
    menu.openPartnerOpFor({ ...row('p-乙'), ...other }, 'model')
    assert.deepEqual([menu.modelPick.open, menu.opDlg.open, menu.opDlg.op], [false, true, 'model'], JSON.stringify(other))
    reset()
  }
  menu.openPartnerOpFor(row('p-乙'), 'info')
  assert.deepEqual([menu.modelPick.open, menu.opDlg.op], [false, 'info'], '別的操作不受影響')
  reset()
})

test('#6994 切換中不收起對話框（返回鍵也一樣），切完才收', () => {
  Object.assign(menu.modelPick, { open: true, friend: row('p-甲'), busy: true })
  menu.closeModelPick()
  assert.equal(menu.modelPick.open, true)
  menu.modelPick.busy = false
  menu.closeModelPick()
  assert.equal(menu.modelPick.open, false)
})

test('#7181 名單右鍵：雲端代理與 Codex 不列「切換模型」；別台的 Claude 與內建通道夥伴照舊列著', async () => {
  const F = (id, o) => ({ id, partnerId: id, nick: id, agent: id, node: info.node, engine: 'claude', status: 'online', ...o })
  for (const f of [F('codex', { engine: 'codex' }), F('codex-off', { engine: 'codex', status: 'offline' }), F('cloud', { cloudNode: true }), F('grok-cloud', { engine: 'grok', kind: 'grok' })]) {
    await menu.openBuddyMenu(f, { clientX: 1, clientY: 1 })
    await settle()
    assert.equal(menu.buddySlots.value, null, `${f.id} 不該有「切換模型」`)
    assert.deepEqual(menu.buddyMenuView.value.rows.map(r => r.key), f.engine === 'codex' ? ['note', 'archive'] : ['archive'], `${f.id} 只剩不必動到視窗的項目`)
  }
  await menu.openBuddyMenu(F('remote', { node: 'other' }), { clientX: 1, clientY: 1 })
  await settle()
  assert.equal(menu.buddySlots.value.model.ok, false)
  await menu.openBuddyMenu(F('gemini', { engine: 'gemini' }), { clientX: 1, clientY: 1 })
  await settle()
  assert.ok(menu.buddySlots.value, '內建通道的切換模型照舊')
  menu.closeBuddyMenu()
  assert.equal(menu.buddySlots.value, null, '選單收起來就沒有這一列')
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const rows = html.slice(html.indexOf('<template v-for="it in buddyMenuView.rows"'))
  assert.match(rows, /<li v-if="it\.key === 'model'"[^>]*>\s*<button [^>]*@click="openPartnerOp\(buddyModelItem\)"/, '「切換模型」那一列跟著選單清單裡的 model 顯示')
})

test('#8048 名單右鍵：別台的 Claude 夥伴走夥伴管理那條，不查這台', async () => {
  const far = { ...row('p-甲'), node: 'W1' }
  await menu.openBuddyMenu(far, { clientX: 1, clientY: 1 }); await settle()
  assert.equal(menu.buddySlots.value.model.ok, false)
  assert.notEqual(menu.buddySlots.value.model.reason, '視窗在另一台電腦上')
  menu.closeBuddyMenu()
})
