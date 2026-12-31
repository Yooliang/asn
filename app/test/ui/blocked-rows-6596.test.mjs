import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { assertNoEl } from '../helpers/render.mjs'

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
globalThis.__TAURI__ = {
  core: { invoke: async cmd => {
    if (cmd === 'startup_info') return { node: 'self', version: 'test' }
    return null
  } },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliTools, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { vendorCards, noVendorNote, autoRunFor } = await import('../../ui/lib/launch/auto-run.mjs')
const { PENDING_TEXT } = await import('../../ui/lib/launch/remote-models.mjs')
const { t: words } = await import('../../ui/lib/i18n/t.mjs')
const PI_REMOTE_NO_LIST = words('launch.pi_no_list')
const { AsnButton, AsnNote, AsnStatus } = await import('../../ui/lib/core/ui-kit.mjs')
const { PI_REMOTE_VERSION_NOTE } = await import('../../ui/lib/mobile/mobile-launch.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PI_MODELS = fs.readFileSync(new URL('../fixtures/pi-list-models-30home.txt', import.meta.url), 'utf8').split(/\r?\n/).slice(1).filter(l => l.trim()).map(l => { const c = l.trim().split(/\s+/); return { provider: c[0], model: c[1], thinking: c[4] === 'yes', images: c[5] === 'yes' } })

function pageTwo() {
  const start = html.indexOf('<asn-choice-group label="模型">')
  const end = html.indexOf('</div>\n      <div v-show="!partnerDlg.progress &amp;&amp; partnerDlg.step === 3"', start)
  assert.ok(start > 0 && end > start, '第 2 頁在 list.html 裡')
  return html.slice(start, end)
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
  const row = label => [...box.querySelectorAll('.asn-choice')].find(r => r.querySelector('.asn-choice-lb').textContent === label)
  return {
    box, tick, row,
    labels: () => [...box.querySelectorAll('.asn-choice-lb')].map(e => e.textContent),
    why: label => row(label).querySelector('.asn-why')?.textContent ?? '',
    grey: label => row(label).disabled === true && row(label).classList.contains('off'),
    pick: async label => { row(label).click(); await tick() },
    note: () => [...box.querySelectorAll('.asn-choice-group ~ *')].map(e => e.textContent.trim()).filter(Boolean).join('／'),
    done: () => { app.unmount(); box.remove() },
  }
}

const FOUND = { binary_found: true }
const TOOLS = { claude: FOUND, codex: FOUND, agy: FOUND, pi: FOUND }
const NO_MINIMAX = PI_MODELS.filter(m => m.provider !== 'minimax')
const NO_MINIMAX_WHY = 'pi 沒有列出 minimax 的模型'
async function openHere(vendor, { tools = TOOLS, models = NO_MINIMAX, done = true } = {}) {
  cliTools.value = tools
  Object.assign(dlg.piInfo, { models, providers: done ? { deepseek: 'ready', minimax: 'ready' } : {}, at: Date.now(), done })
  Object.assign(dlg.partnerDlg, { open: true, node: 'self', step: 2, vendor, profile: vendor === 'claude' ? 'claude' : 'pi', model: '', piModel: '' })
  await Vue.nextTick()
}
const close = async () => { Object.assign(dlg.partnerDlg, { open: false, node: '', vendor: '', profile: 'claude', step: 1 }); cliTools.value = {}; remoteLaunchers.value = {}; dlg.piInfo.done = false; await Vue.nextTick() }

test('#6596 pi 登入了但沒列出它的模型：那一列變灰、寫原因、排最後，按了選中的廠牌不變', async () => {
  await openHere('claude')
  const v = await mount()
  try {
    assert.deepEqual(v.labels(), ['Claude', 'Codex', 'Gemini', 'DeepSeek', 'Grok', 'MiniMax'], '能選的、尚未安裝、開不了')
    assert.ok(v.grey('MiniMax'))
    assert.equal(v.why('MiniMax'), NO_MINIMAX_WHY, '原因是 MiniMax 自己的，不是選中的 Claude 的')
    assertNoEl(v.row('MiniMax'), '.asn-choice-tag')
    assertNoEl(v.row('MiniMax'), '.asn-choice-go')
    for (const l of ['Claude', 'Codex', 'Gemini', 'DeepSeek']) { assert.equal(v.grey(l), false, l); assert.equal(v.why(l), '', l) }
    await v.pick('MiniMax')
    assert.equal(dlg.partnerDlg.vendor, 'claude')
    assert.equal(v.note(), '', '下面不再另外寫一行')
  } finally { v.done(); await close() }
})

test('#6596 pi 的資料還沒查完：不先變灰；選到它時下面寫正在讀取，查完才照結果', async () => {
  await openHere('minimax', { models: [], done: false })
  const v = await mount()
  try {
    assert.equal(v.grey('MiniMax'), false)
    assert.equal(v.grey('DeepSeek'), false)
    assert.equal(v.note(), PENDING_TEXT)
    assert.equal(dlg.partnerCanRun.value, false)
    Object.assign(dlg.piInfo, { models: PI_MODELS, providers: { deepseek: 'ready', minimax: 'ready' }, done: true })
    await v.tick()
    assert.equal(dlg.partnerDlg.vendor, 'minimax')
    assert.equal(v.note(), '')
    assert.equal(dlg.partnerCanRun.value, true)
  } finally { v.done(); await close() }
})

test('#6596 開不了的那列：圖示與名稱變淡，原因不變淡（照真的樣式檔算）', async () => {
  const style = document.createElement('style')
  style.textContent = fs.readFileSync(new URL('../../ui/parts/choice-card.css', import.meta.url), 'utf8')
  document.head.appendChild(style)
  await openHere('claude', { models: NO_MINIMAX })
  const v = await mount()
  try {
    const row = [...v.box.querySelectorAll('.asn-choice')].find(r => r.querySelector('.asn-choice-lb').textContent === 'MiniMax')
    const opacity = el => getComputedStyle(el).opacity || '1'
    assert.deepEqual([row, row.querySelector('.asn-choice-ic'), row.querySelector('.asn-choice-lb'), row.querySelector('.asn-why')].map(opacity), ['1', '.55', '.55', '1'])
  } finally { v.done(); style.remove(); await close() }
})

test('#6596 選著的那家查完才知道開不了：改選第一個能選的，不停在灰的那一列', async () => {
  await openHere('minimax', { models: [], done: false })
  const v = await mount()
  try {
    Object.assign(dlg.piInfo, { models: NO_MINIMAX, providers: { deepseek: 'ready', minimax: 'ready' }, done: true })
    await v.tick()
    assert.ok(v.grey('MiniMax'))
    assert.equal(dlg.partnerDlg.vendor, 'claude')
  } finally { v.done(); await close() }
})

test('#6596 別台有 pi、但沒回報模型清單：兩家都灰，原因寫要去那台打開哪一項', async () => {
  remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'gemini' }, { id: 'pi' }], cwd_allow: ['D:/work'] } }
  Object.assign(dlg.partnerDlg, { open: true, node: 'desk2', step: 2, vendor: 'claude', profile: 'claude' })
  const v = await mount()
  try {
    for (const l of ['DeepSeek', 'MiniMax']) { assert.ok(v.grey(l), l); assert.equal(v.why(l), PI_REMOTE_NO_LIST, l) }
    assert.equal(v.grey('Claude'), false)
    assert.equal(v.note(), '')
  } finally { v.done(); await close() }
})

test('#6596 沒有對照的新廠牌、每條路都不通：灰，原因照 autoRunFor 的字', () => {
  const no = { status: 'no', why: '不支援' }
  const row = { id: 'newbie', label: '新廠牌', installed: true, channels: { acp: no, pi: no, term: no } }
  const [c] = vendorCards([row], { runOf: autoRunFor })
  assert.deepEqual([c.disabled, c.badge.kind, c.why], [true, 'blocked', '這個廠牌現在沒有能用的開法'])
})

test('#6596 全部都不能選才在下面寫一句；電腦上的程式還沒偵測完時不寫', async () => {
  const none = Object.fromEntries(['claude', 'codex', 'agy', 'grok', 'pi'].map(k => [k, { binary_found: false }]))
  await openHere('claude', { tools: none })
  const v = await mount()
  try {
    assert.equal(v.note(), '這台現在沒有能開的廠牌')
    cliTools.value = {}
    await v.tick()
    assert.equal(v.note(), '')
  } finally { v.done(); await close() }
  assert.equal(noVendorNote([]), '')
  assert.equal(noVendorNote([{ disabled: true }, { disabled: false }]), '')
})
