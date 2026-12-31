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
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Text', 'Comment', 'DocumentFragment', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue
let mcodeLogin = 'out'
let farLaunchers = {}
globalThis.__TAURI__ = {
  core: { invoke: async cmd => {
    if (cmd === 'startup_info') return { node: 'self', version: 'test' }
    if (cmd === 'ai_cli_status') return { tools: [{ id: 'mcode', installed: true, login: mcodeLogin }] }
    if (cmd === 'relay_launchers') return { machines: Object.entries(farLaunchers).map(([node, launcher]) => ({ node, launcher })) }
    return null
  } },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliTools, refreshCliStatus, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')

const card = id => dlg.dlgVendors.value.find(m => m.id === id)
async function on(node, setup, run) {
  setup()
  await refreshCliStatus(true)
  Object.assign(dlg.partnerDlg, { open: true, step: 2, node, deviceLabel: '書房電腦', vendor: 'claude', profile: 'claude' })
  await Vue.nextTick()
  try { await run() } finally {
    dlg.vendorLogin.back()
    Object.assign(dlg.partnerDlg, { open: false, step: 1, node: '', vendor: '', profile: 'claude' })
    Object.assign(dlg.piInfo, { models: [], providers: {}, done: false })
    cliTools.value = {}
    remoteLaunchers.value = {}
    mcodeLogin = 'out'
    await Vue.nextTick()
  }
}
const until = async ok => { for (let i = 0; i < 50 && !ok(); i++) await new Promise(r => setImmediate(r)) }

test('#1918 這台沒有 pi、MiniMax 自己的程式沒登入：先去登入；登入好了自己回來選好，開的是它自己的程式', async () => {
  await on('self', () => { cliTools.value = { claude: { binary_found: true }, mcode: { binary_found: true } } }, async () => {
    assert.deepEqual([card('minimax').badge.kind, card('minimax').disabled, card('deepseek').badge.kind], ['loggedOut', true, 'missing'])
    dlg.startVendorLogin(card('minimax'))
    assert.deepEqual([dlg.vendorLogin.state.tool, dlg.vendorLogin.state.canOpen], ['mcode', true])
    await until(() => false)
    assert.equal(dlg.vendorLogin.state.id, 'minimax', '還沒登入就留在登入那一步')
    mcodeLogin = 'in'
    await dlg.vendorLogin.recheck()
    await until(() => dlg.partnerDlg.vendor === 'minimax')
    assert.deepEqual([dlg.vendorLogin.state.id, dlg.partnerDlg.vendor, dlg.partnerDlg.profile, dlg.partnerCanRun.value], ['', 'minimax', 'minimax', true])
  })
})

test('#1918 這台有 pi 而且登入了這一家：照舊經 pi；pi 沒登入、自己的程式登入了，就用自己的', async () => {
  const tools = { claude: { binary_found: true }, pi: { binary_found: true }, mcode: { binary_found: true } }
  for (const [models, want] of [[[{ provider: 'minimax', model: 'MiniMax-M3.1' }], 'pi'], [[{ provider: 'xai', model: 'grok-4.7' }], 'minimax']]) {
    await on('self', () => { mcodeLogin = 'in'; cliTools.value = tools; Object.assign(dlg.piInfo, { models, providers: {}, at: Date.now(), done: true }) }, async () => {
      assert.deepEqual([card('minimax').profileId, card('minimax').disabled], [want, false])
    })
  }
})

test('#1918 替別台開、那台自己的程式沒登入：去登入寫要打哪個指令；那台回報登入了就回來選好', async () => {
  const there = login => ({ desk2: { profiles: [{ id: 'claude' }, { id: 'minimax', mode: 'background', engine: 'acp', login }], cwd_allow: ['D:/work'] } })
  await on('desk2', () => { remoteLaunchers.value = there('out') }, async () => {
    assert.equal(card('minimax').badge.kind, 'loggedOut')
    dlg.startVendorLogin(card('minimax'))
    assert.match(dlg.vendorLogin.state.steps.join(' '), /mcode login/)
    farLaunchers = there('in')
    await dlg.vendorLogin.recheck()
    await until(() => dlg.partnerDlg.vendor === 'minimax')
    assert.deepEqual([dlg.partnerDlg.vendor, dlg.partnerDlg.profile], ['minimax', 'minimax'])
  })
})
