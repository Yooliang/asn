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
const { BADGE_TEXT } = await import('../../ui/lib/launch/auto-run.mjs')
const { launchVendorCards } = await import('../../ui/lib/mobile/mobile-launch.mjs')

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const html = read('pages/list/list.html')
const piFixture = fs.readFileSync(new URL('../fixtures/pi-list-models-30home.txt', import.meta.url), 'utf8')
const PI_MODELS = piFixture.split(/\r?\n/).slice(1).filter(l => l.trim()).map(l => { const c = l.trim().split(/\s+/); return { provider: c[0], model: c[1], thinking: c[4] === 'yes', images: c[5] === 'yes' } })
const RUN_TEXTS = [BADGE_TEXT.term, BADGE_TEXT.noTerm]

function vendorBlock() {
  const start = html.indexOf('<asn-choice-group label="模型">')
  const end = html.indexOf('</asn-choice-group>', start)
  assert.ok(start > 0 && end > start, '第 2 頁的廠牌區在 list.html 裡')
  return html.slice(start, end + '</asn-choice-group>'.length)
}

async function mountVendors() {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const app = Vue.createApp({
    components: { 'asn-choice-group': AsnChoiceGroup, 'asn-choice-card': AsnChoiceCard },
    setup: () => ({ partnerDlg: dlg.partnerDlg, dlgVendors: dlg.dlgVendors, pickPartnerModel: dlg.pickPartnerModel }),
    template: vendorBlock(),
  })
  app.mount(box)
  await Vue.nextTick()
  const group = box.querySelector('.asn-choice-group')
  const rows = group ? [...group.children].filter(el => el.classList.contains('asn-choice')) : []
  const brief = rows.map(r => [r.querySelector('.asn-choice-lb')?.textContent ?? '', r.querySelector('.asn-choice-tag')?.textContent ?? ''])
  return { box, group, rows, brief, unmount: () => { app.unmount(); box.remove() } }
}

function assertEveryRowHasRun(view, ids) {
  assert.ok(view.group, '廠牌區是一個 radiogroup 清單')
  assert.equal(view.rows.length, ids.length, '每個廠牌一列，清單裡只有廠牌列')
  for (const [label, tag] of view.brief) assert.ok(RUN_TEXTS.includes(tag), `${label} 的右邊要標開法，拿到「${tag}」`)
}

test('#6584 替別台開（真回報格式＋真 pi 清單）：每個廠牌一列，右邊都標開法，終端畫面的也有字', async () => {
  remoteLaunchers.value = { desk2: { profiles: [{ id: 'claude' }, { id: 'gemini' }, { id: 'grok' }, { id: 'muse', mode: 'background' }, { id: 'pi' }], cwd_allow: ['D:/work'], pi_models: PI_MODELS } }
  dlg.partnerDlg.node = 'desk2'
  const ids = dlg.dlgVendors.value.map(v => v.id)
  assert.deepEqual(ids, ['claude', 'gemini', 'grok', 'muse', 'deepseek', 'minimax'])
  const view = await mountVendors()
  try {
    assertEveryRowHasRun(view, ids)
    assert.deepEqual(view.brief, [['Claude', '終端畫面'], ['Gemini', '無終端畫面'], ['Grok', '無終端畫面'], ['Muse', '無終端畫面'], ['DeepSeek', '終端畫面'], ['MiniMax', '終端畫面']])
    const narrow = launchVendorCards(remoteLaunchers.value.desk2).map(v => v.badge.text)
    assert.deepEqual(view.brief.map(([, tag]) => tag), narrow, '窄版用同一份資料與文字')
  } finally { view.unmount(); dlg.partnerDlg.node = '' }
})

test('#6584 開在這台（真 pi 清單）：每個廠牌一列，右邊都標開法', async () => {
  cliTools.value = { claude: { binary_found: true }, codex: { binary_found: true }, agy: { binary_found: true }, grok: { binary_found: true }, muse: { binary_found: true }, pi: { binary_found: true } }
  Object.assign(dlg.piInfo, { models: PI_MODELS, providers: { deepseek: 'ready', minimax: 'ready' }, at: Date.now(), done: true })
  dlg.partnerDlg.node = 'self'
  const ids = dlg.dlgVendors.value.map(v => v.id)
  assert.deepEqual(ids, ['claude', 'codex', 'gemini', 'grok', 'muse', 'deepseek', 'minimax'])
  const view = await mountVendors()
  try {
    assertEveryRowHasRun(view, ids)
    assert.deepEqual(view.brief.map(([, tag]) => tag), ['終端畫面', '終端畫面', '無終端畫面', '無終端畫面', '無終端畫面', '終端畫面', '終端畫面'])
  } finally { view.unmount(); dlg.partnerDlg.node = ''; cliTools.value = {} }
})

test('#6584 廠牌清單一列一個，外框與間距跟第 1 頁設備列同一套；小卡片流的換行排法不再用', () => {
  const card = read('parts/choice-card.css'), base = read('themes/base/style.css')
  const rule = (css, sel) => css.match(new RegExp(`(?:^|\\n)${sel.replace(/\./g, '\\.')}\\{([^}]*)\\}`))?.[1] ?? ''
  const decl = (body, prop) => body.match(new RegExp(`(?:^|;)${prop}:([^;]*)`))?.[1] ?? ''
  const group = rule(card, '.asn-choice-group'), devices = rule(base, '.partner-devices')
  assert.equal(decl(group, 'flex-direction'), 'column', '一列一個')
  assert.ok(!group.includes('flex-wrap'), '不再是換行的小卡片流')
  assert.equal(decl(group, 'gap'), decl(devices, 'gap'), '列與列的間距跟第 1 頁一樣')
  assert.equal(decl(rule(card, '.asn-choice'), 'padding'), decl(rule(base, '.pdevice'), 'padding'), '列的內距跟第 1 頁一樣')
  assert.equal(decl(rule(card, '.asn-choice.off'), 'opacity'), decl(rule(base, '.pdevice.off'), 'opacity'), '反灰深淺跟第 1 頁一樣')
})
