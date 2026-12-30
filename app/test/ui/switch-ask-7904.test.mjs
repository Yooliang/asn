import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const { setInterval: realInterval, setTimeout: realTimeout } = globalThis
const quiet = real => (fn, ms, ...a) => { const t = real(fn, ms, ...a); t.unref?.(); return t }
globalThis.setInterval = quiet(realInterval)
globalThis.setTimeout = quiet(realTimeout)
for (const k of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue

const PID = 'p_0123456789abcdef0123'
const QUERY = { ok: true, canSwitch: true, idle: true, model: 'haiku', pid: 220, sessionId: 'sid-1', viaPlugin: true }
const runs = []
const runReply = () => new Promise(done => runs.push(done))
globalThis.__TAURI__ = { core: { invoke: async cmd => {
  if (cmd === 'startup_info') return { node: 'M1', version: 'test' }
  if (cmd === 'model_switch_query') return QUERY
  if (cmd === 'model_switch_run') return runReply()
  return null
} } }

const { ActionBar } = await import('../../ui/lib/chat/actionbar.mjs')
const { AsnModelPicker } = await import('../../ui/lib/launch/model-picker.mjs')
const { claudeChoices } = await import('../../ui/lib/launch/model-choices.mjs')
const { STUCK_SCREENS } = await import('../../ui/lib/launch/stuck-screens.mjs')
const { pageScreen } = await import('../../ui/shells/page-screen.mjs')
const menu = await import('../../ui/pages/list/buddy-menu.mjs')
const { core, friends } = await import('../../ui/pages/list/core-roster.mjs')
const { info } = await import('../../ui/pages/list/startup-prefs.mjs')

const ASKS = STUCK_SCREENS.find(s => s.code === 'switch_model').label
const SWITCHING = claudeChoices(QUERY).busy
const friend = (o = {}) => ({ id: `M1/${PID}`, node: 'M1', agent: 'Rosa', nick: 'Rosa', partnerId: PID, engine: 'claude', status: 'online', ...o })
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }
const button = text => [...win.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const press = async el => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true })); await settle() }
const pickAndSwitch = async label => {
  await press([...win.document.body.querySelectorAll('[data-pick="model"] button')].find(b => b.textContent.includes(label)))
  await press(button('切換'))
}
const dlgText = () => win.document.body.querySelector('.dlg')?.textContent ?? ''

async function mountBar(t) {
  runs.length = 0
  const f = Vue.ref(friend()), notes = []
  const api = { authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [] }), modelSwitchQuery: async () => QUERY, modelSwitchRun: runReply }
  const host = win.document.body.appendChild(win.document.createElement('div'))
  const app = Vue.createApp({ render: () => Vue.h(ActionBar, { friend: f.value, selfNode: 'M1', skin: 'aero', api, onOpRecord: r => notes.push(r) }) })
  app.mount(host)
  t.after(() => { app.unmount(); host.remove() })
  await settle()
  const start = async label => {
    await press(host.querySelector('[data-slot="model"]'))
    await pickAndSwitch(label)
  }
  return { f, notes, start }
}

test('#7904 對話上方：切換途中 Claude 停下來問，視窗自己收起來，不再擋住要回答的框', async t => {
  const { f, notes, start } = await mountBar(t)
  await start('Opus')
  assert.ok(dlgText().includes(SWITCHING))
  assert.equal(pageScreen.covered(), true, '視窗開著時詢問框不放選項')
  f.value = friend({ psm: ASKS })
  await settle()
  assert.equal(dlgText(), '')
  assert.equal(pageScreen.covered(), false)
  assert.deepEqual(notes, [], '還沒有結果')
  runs[0]({ ok: true })
  await settle()
  assert.equal(dlgText(), '', '結果回來不會把視窗再開起來')
  assert.deepEqual(notes.map(n => n.text), ['Rosa：已切換為 Opus 5.6'])
})

test('#7904 對話上方：Claude 沒有問，視窗照舊開著，換好寫在視窗裡', async t => {
  const { f, notes, start } = await mountBar(t)
  await start('Opus')
  f.value = friend({ status: 'busy' })
  await settle()
  assert.ok(dlgText().includes(SWITCHING))
  runs[0]({ ok: true })
  await settle()
  assert.ok(dlgText().includes('已切換為 Opus 5.6'))
  assert.equal(notes.length, 1)
})

test('#7904 收起來之後又開一次：前一次的結果不寫進後一次的視窗', async t => {
  const { f, notes, start } = await mountBar(t)
  await start('Opus')
  f.value = friend({ psm: ASKS })
  await settle()
  f.value = friend()
  await settle()
  await start('Sonnet')
  runs[0]({ ok: false, reason: '前一次的原因' })
  await settle()
  assert.ok(dlgText().includes(SWITCHING), '後一次還在跑')
  assert.ok(!dlgText().includes('前一次的原因'))
  runs[1]({ ok: true })
  await settle()
  assert.ok(dlgText().includes('已切換為 Sonnet 5.6'))
  assert.deepEqual(notes.map(n => n.text), ['Rosa：沒有成功：前一次的原因', 'Rosa：已切換為 Sonnet 5.6'])
})

test('#7904 名單右鍵：問的是這一位才收，結果照舊留在這一位的對話', async t => {
  runs.length = 0
  info.node = 'M1'
  const other = friend({ id: 'M1/other', partnerId: 'p_1123456789abcdef0123', nick: 'Nora', agent: 'Nora' })
  const kept = t.mock.method(core, 'addBarRecord', () => {})
  friends.value = [friend(), other]
  const page = { render: () => (menu.modelPick.open ? Vue.h(AsnModelPicker, { friend: menu.modelPick.friend, switcher: menu.modelSwitcher.value, onBusy: on => { menu.modelPick.busy = on }, onClose: menu.closeModelPick, onRecord: menu.onModelRecord }) : null) }
  const host = win.document.body.appendChild(win.document.createElement('div'))
  const app = Vue.createApp(page)
  app.mount(host)
  t.after(() => { app.unmount(); host.remove() })
  menu.openPartnerOpFor(friend(), 'model')
  await settle()
  await pickAndSwitch('Opus')
  friends.value = [friend(), { ...other, psm: ASKS }]
  await settle()
  assert.deepEqual([menu.modelPick.open, menu.modelPick.busy], [true, true])
  friends.value = [friend({ psm: ASKS }), other]
  await settle()
  assert.equal(menu.modelPick.open, false)
  assert.equal(dlgText(), '')
  runs[0]({ ok: true })
  await settle()
  assert.equal(menu.modelPick.open, false)
  assert.deepEqual(kept.mock.calls.map(c => c.arguments.slice(0, 2)), [[`M1/${PID}`, 'Rosa：已切換為 Opus 5.6']])
})
