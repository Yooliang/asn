import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

mock.method(console, 'info', () => {})
mock.method(console, 'warn', () => {})
mock.method(console, 'error', () => {})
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
const asked = []
let modelsAnswer = () => null
globalThis.__TAURI__ = {
  core: { invoke: async (cmd, args) => {
    if (cmd === 'startup_info') return { node: 'self', version: 'test' }
    if (cmd === 'agent_models') { asked.push(args); return modelsAnswer(args) }
    return null
  } },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliTools, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { AsnButton, AsnNote, AsnStatus } = await import('../../ui/lib/core/ui-kit.mjs')
const { PI_REMOTE_VERSION_NOTE } = await import('../../ui/lib/mobile/mobile-launch.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PI_MODELS = fs.readFileSync(new URL('../fixtures/pi-list-models-30home.txt', import.meta.url), 'utf8').split(/\r?\n/).slice(1).filter(l => l.trim()).map(l => { const c = l.trim().split(/\s+/); return { provider: c[0], model: c[1], thinking: c[4] === 'yes', images: c[5] === 'yes' } })

function pageTwo() {
  const start = html.indexOf('<asn-choice-group label="模型">')
  const end = html.indexOf('</asn-choice-group>', start)
  assert.ok(start > 0 && end > start, '第 2 頁的廠牌區在 list.html 裡')
  return html.slice(start, end + '</asn-choice-group>'.length)
}

async function mount() {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { AsnChoiceGroup, AsnChoiceCard, AsnButton, AsnNote, AsnStatus },
    setup: () => ({ ...dlg, PI_REMOTE_VERSION_NOTE }),
    template: pageTwo(),
  })
  app.mount(box)
  const tick = async () => { for (let i = 0; i < 4; i++) { await new Promise(r => setImmediate(r)); await Vue.nextTick() } }
  await tick()
  const groups = () => [...box.querySelectorAll('[role="group"]')]
  return {
    box, tick, groups,
    labels: () => [...box.querySelectorAll('.asn-choice-lb')].map(e => e.textContent),
    rowBefore: () => groups()[0]?.previousElementSibling?.querySelector('.asn-choice-lb')?.textContent ?? null,
    pick: async label => { [...box.querySelectorAll('.asn-choice')].find(r => r.querySelector('.asn-choice-lb').textContent === label).dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await tick() },
    select: () => box.querySelector('.partner-model-pick select'),
    done: () => { app.unmount(); box.remove() },
  }
}

const TOOLS = { claude: { binary_found: true }, codex: { binary_found: true }, agy: { binary_found: true }, grok: { binary_found: true }, pi: { binary_found: true } }
async function openHere(vendor, profile = vendor) {
  cliTools.value = TOOLS
  Object.assign(dlg.piInfo, { models: PI_MODELS, providers: { deepseek: 'ready', minimax: 'ready' }, at: Date.now(), done: true })
  Object.assign(dlg.partnerDlg, { open: true, node: 'self', step: 1, vendor, profile, model: '', piModel: '' })
  await Vue.nextTick()
  dlg.partnerDlg.step = 2
  await Vue.nextTick()
}
const close = async () => { Object.assign(dlg.partnerDlg, { open: false, node: '', vendor: '', profile: 'claude', model: '', piModel: '', step: 1 }); cliTools.value = {}; remoteLaunchers.value = {}; asked.length = 0; modelsAnswer = () => null; await Vue.nextTick() }

test('#6590 型號區接在選中的那一列後面，換選別列跟著移，整頁只有一個', async () => {
  await openHere('claude')
  const v = await mount()
  try {
    assert.equal(v.groups().length, 1)
    assert.equal(v.rowBefore(), 'Claude')
    assert.equal(v.groups()[0].getAttribute('aria-label'), 'Claude 的型號')
    assert.ok(v.select(), '下拉在型號區裡')
    assert.equal(v.box.querySelectorAll('.partner-model-pick').length, 1)
    await v.pick('DeepSeek')
    assert.equal(v.groups().length, 1)
    assert.equal(v.rowBefore(), 'DeepSeek')
    assert.ok([...v.select().options].some(o => o.value.includes('deepseek')), '經 pi 的廠牌列 pi 的模型')
    await v.pick('Claude')
    assert.equal(v.rowBefore(), 'Claude')
  } finally { v.done(); await close() }
})

test('#6590 選過的型號不在清單裡了：下拉照樣寫出那個名字，但不能再選', async () => {
  await openHere('claude')
  const v = await mount()
  try {
    dlg.partnerDlg.model = 'claude-gone-1'
    await v.tick()
    const gone = [...v.select().options].find(o => o.value === 'claude-gone-1')
    assert.ok(gone?.disabled, v.select().innerHTML)
    assert.equal(gone.textContent, 'claude-gone-1')
  } finally { v.done(); await close() }
})

test('#6590 沒選、選中的列不能選時都沒有型號區，不留空的一塊', async () => {
  await openHere('', '')
  const v = await mount()
  try {
    assert.equal(v.groups().length, 0, '沒選')
    await v.pick('Claude')
    assert.equal(v.groups().length, 1)
    dlg.dlgLoginOut.value = { claude: true }
    await v.tick()
    assert.notEqual(v.rowBefore(), 'Claude', '選中的那家變成尚未登入')
    assert.equal(dlg.vendorModelShown({ id: 'claude', profileId: 'claude', label: 'Claude', disabled: true }), false)
  } finally { v.done(); dlg.dlgLoginOut.value = {}; await close() }
})

test('#6590 沒有型號可選的廠牌不出現空的區塊', async () => {
  remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'mytool', label: '自訂工具' }], cwd_allow: ['D:/work'] } }
  Object.assign(dlg.partnerDlg, { open: true, node: 'desk2', step: 2, vendor: 'mytool', profile: 'mytool', model: '' })
  const v = await mount()
  try {
    assert.equal(dlg.launchModel.value.show, false)
    for (const g of v.groups()) assert.ok(g.textContent.trim(), '有區塊就要有東西')
  } finally { v.done(); await close() }
})

test('#6590 那台是舊版、不能指定型號：沒有下拉，那句說明在選中的那一列下面', async () => {
  remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'gemini' }], cwd_allow: ['D:/work'] } }
  Object.assign(dlg.partnerDlg, { open: true, node: 'desk2', step: 2, vendor: 'claude', profile: 'claude', model: '' })
  const v = await mount()
  try {
    assert.ok(!v.select())
    assert.equal(v.rowBefore(), 'Claude')
    assert.equal(v.groups()[0].textContent.trim(), dlg.launchModel.value.note)
    assert.ok(dlg.launchModel.value.note)
  } finally { v.done(); await close() }
})

test('#6590 清單讀不到：重新讀取在那一列下面，按了真的再問一次', async () => {
  modelsAnswer = () => { throw new Error('讀不到') }
  await openHere('gemini')
  const v = await mount()
  try {
    await v.tick()
    assert.equal(v.rowBefore(), 'Gemini')
    const before = asked.length
    assert.ok(before > 0, '進第 2 頁就會問清單')
    const retry = [...v.groups()[0].querySelectorAll('button')].at(-1)
    assert.ok(retry, `型號區裡有重新讀取，拿到：${v.groups()[0].textContent}`)
    retry.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    await v.tick()
    assert.equal(asked.length, before + 1)
    assert.equal(asked.at(-1).force, true)
  } finally { v.done(); await close() }
})

test('#6590 選好型號後到第 3 頁再按上一步，型號還在', async () => {
  await openHere('claude')
  const v = await mount()
  try {
    const pickId = [...v.select().options].map(o => o.value).find(Boolean)
    v.select().value = pickId
    v.select().dispatchEvent(new win.Event('change', { bubbles: true }))
    await v.tick()
    assert.equal(dlg.partnerDlg.model, pickId)
    dlg.partnerNext()
    await v.tick()
    assert.equal(dlg.partnerDlg.step, 3)
    dlg.partnerBack()
    await v.tick()
    assert.equal(dlg.partnerDlg.step, 2)
    assert.equal(dlg.partnerDlg.model, pickId)
    assert.equal(v.select().value, pickId)
  } finally { v.done(); await close() }
})
