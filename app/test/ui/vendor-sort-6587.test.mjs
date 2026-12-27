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
globalThis.__TAURI__ = {
  core: { invoke: async cmd => (cmd === 'startup_info' ? { node: 'self', version: 'test' } : null) },
  event: { listen: async () => () => {}, emit: async () => {} },
}

const dlg = await import('../../ui/pages/list/partner-dialog.mjs')
const { cliTools, remoteLaunchers } = await import('../../ui/pages/list/launch-state.mjs')
const { AsnChoiceCard, AsnChoiceGroup } = await import('../../ui/parts/choice-card.mjs')
const { launchBadge, sortVendorCards, vendorCards } = await import('../../ui/lib/launch/auto-run.mjs')
const { launchVendorCards } = await import('../../ui/lib/mobile/mobile-launch.mjs')
const { MODEL_CATALOG } = await import('../../ui/lib/launch/model-catalog.mjs')
const { PI_ONLY_VENDORS } = await import('../../ui/lib/launch/pi-models.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const piFixture = fs.readFileSync(new URL('../fixtures/pi-list-models-30home.txt', import.meta.url), 'utf8')
const PI_MODELS = piFixture.split(/\r?\n/).slice(1).filter(l => l.trim()).map(l => { const c = l.trim().split(/\s+/); return { provider: c[0], model: c[1], thinking: c[4] === 'yes', images: c[5] === 'yes' } })
const NO_DEEPSEEK = PI_MODELS.filter(m => m.provider !== 'deepseek')
const cat = id => MODEL_CATALOG.find(m => m.id === id && !m.channelOnly) ?? PI_ONLY_VENDORS.find(v => v.id === id)
const card = (id, opts = {}) => { const row = { ...cat(id), installed: opts.installed ?? true }; const badge = launchBadge(row, { loggedOut: opts.loggedOut === true }); return { ...row, badge, disabled: badge.disabled } }
const brief = cards => cards.map(c => [c.id, c.badge.kind])

function vendorBlock() {
  const start = html.indexOf('<asn-choice-group label="模型">')
  const end = html.indexOf('</asn-choice-group>', start)
  assert.ok(start > 0 && end > start, '第 2 頁的廠牌區在 list.html 裡')
  return html.slice(start, end + '</asn-choice-group>'.length)
}

async function shownVendors() {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { 'asn-choice-group': AsnChoiceGroup, 'asn-choice-card': AsnChoiceCard },
    setup: () => ({ partnerDlg: dlg.partnerDlg, dlgVendors: dlg.dlgVendors, pickPartnerModel: dlg.pickPartnerModel }),
    template: vendorBlock(),
  })
  app.mount(box)
  await Vue.nextTick()
  const rows = [...(box.querySelector('.asn-choice-group')?.children ?? [])].filter(el => el.classList.contains('asn-choice'))
  const out = rows.map(r => [r.querySelector('.asn-choice-lb')?.textContent ?? '', r.querySelector('.asn-choice-tag')?.textContent ?? ''])
  app.unmount()
  box.remove()
  return out
}

test('#6587 排序純函式：能選的在前，尚未登入在尚未安裝前面；同一組內維持原本順序，不改傳進來的清單', () => {
  const mixed = [card('claude', { loggedOut: true }), card('codex', { installed: false }), card('gemini'), card('deepseek', { loggedOut: true }), card('grok'), card('minimax', { installed: false }), { id: 'my-tool', badge: { text: '', disabled: false, kind: '' } }]
  const before = mixed.map(c => c.id)
  assert.deepEqual(brief(sortVendorCards(mixed)), [['gemini', 'noTerm'], ['grok', 'noTerm'], ['my-tool', ''], ['claude', 'loggedOut'], ['deepseek', 'loggedOut'], ['codex', 'missing'], ['minimax', 'missing']])
  assert.deepEqual(mixed.map(c => c.id), before, '傳進來的清單不被改動')
  const ready = [card('claude'), card('codex'), card('gemini'), card('grok')]
  assert.deepEqual(sortVendorCards(ready).map(c => c.id), ['claude', 'codex', 'gemini', 'grok'], '全部能選時照目錄順序')
  const tail = [card('grok', { installed: false }), card('claude', { installed: false }), card('codex', { loggedOut: true }), card('gemini', { loggedOut: true })]
  assert.deepEqual(sortVendorCards(tail).map(c => c.id), ['codex', 'gemini', 'grok', 'claude'], '要處理的組內也照原本順序')
})

test('#6587 vendorCards 出來就是排好的：設計稿那份清單（Claude、Codex、Gemini、Grok 能選，DeepSeek 尚未登入，MiniMax 尚未安裝）', () => {
  const rows = ['claude', 'codex', 'gemini', 'grok', 'deepseek', 'minimax'].map(id => ({ ...cat(id), installed: id !== 'minimax' }))
  const rowsMissingFirst = [rows[5], rows[4], ...rows.slice(0, 4)]
  const want = [['claude', '終端畫面'], ['codex', '終端畫面'], ['gemini', '無終端畫面'], ['grok', '無終端畫面'], ['deepseek', '尚未登入'], ['minimax', '尚未安裝']]
  assert.deepEqual(vendorCards(rows, { loggedOut: { deepseek: true } }).map(c => [c.id, c.badge.text]), want)
  assert.deepEqual(vendorCards(rowsMissingFirst, { loggedOut: { deepseek: true } }).map(c => [c.id, c.badge.text]), want)
})

test('#6587 替別台開（真回報格式＋真 pi 清單）：畫面上能選的在上，尚未登入、尚未安裝在下；窄版同一份順序', async () => {
  remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'gemini' }, { id: 'pi' }], cwd_allow: ['D:/work'], pi_models: NO_DEEPSEEK } }
  dlg.dlgLoginOut.value = { claude: true }
  dlg.partnerDlg.node = 'desk2'
  try {
    const shown = await shownVendors()
    assert.deepEqual(shown, [['Gemini', '無終端畫面'], ['MiniMax', '終端畫面'], ['Claude', '尚未登入'], ['DeepSeek', '尚未登入'], ['Grok', '尚未安裝']])
    const narrow = launchVendorCards(remoteLaunchers.value.desk2, { loggedOut: { claude: true } }).map(v => [v.label, v.badge.text])
    assert.deepEqual(shown, narrow, '窄版用同一份資料與順序')
  } finally { dlg.partnerDlg.node = ''; dlg.dlgLoginOut.value = {}; remoteLaunchers.value = {} }
})

test('#6587 開在這台（真 pi 清單）：畫面上能選的在上，尚未登入、尚未安裝在下，組內照目錄順序', async () => {
  cliTools.value = { claude: { binary_found: true }, codex: { binary_found: true }, agy: { binary_found: true }, pi: { binary_found: true } }
  Object.assign(dlg.piInfo, { models: NO_DEEPSEEK, providers: { minimax: 'ready' }, at: Date.now(), done: true })
  dlg.dlgLoginOut.value = { codex: true }
  dlg.partnerDlg.node = 'self'
  try {
    assert.deepEqual(await shownVendors(), [['Claude', '終端畫面'], ['Gemini', '無終端畫面'], ['MiniMax', '終端畫面'], ['Codex', '尚未登入'], ['DeepSeek', '尚未登入'], ['Grok', '尚未安裝']])
  } finally { dlg.partnerDlg.node = ''; dlg.dlgLoginOut.value = {}; cliTools.value = {} }
})

test('#1917 這台沒裝 pi、裝了 DeepSeek 自己的程式：開新夥伴的 DeepSeek 用自己的程式，還是只有一列', async () => {
  const { cliStatus } = await import('../../ui/pages/list/launch-state.mjs')
  const before = [cliTools.value, cliStatus.value]
  try {
    dlg.partnerDlg.node = 'self'
    cliTools.value = { dsh: { id: 'dsh', installed: true, found: true, path: 'C:/npm/dsh.cmd' } }
    cliStatus.value = { dsh: { id: 'dsh', login: 'out' } }
    const rows = () => dlg.dlgVendors.value.filter(v => v.id === 'deepseek')
    assert.deepEqual(rows().map(v => [v.profileId, v.badge.kind]), [['deepseek', 'login']])
    cliStatus.value = { dsh: { id: 'dsh', login: 'unknown' } }
    assert.deepEqual(rows().map(v => [v.profileId, v.disabled]), [['deepseek', false]])
    cliTools.value = {}
    assert.deepEqual(rows().map(v => v.profileId), ['pi'])
  } finally { [cliTools.value, cliStatus.value] = before; dlg.partnerDlg.node = '' }
})
