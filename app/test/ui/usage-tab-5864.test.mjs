import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'

const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const tabs = m => m.findAll('.dv-tabs button').map(b => b.textContent.trim())
const dev = (key, extra = {}) => withIdentity({ key, label: key, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...extra })

const usage = { loading: false, error: '', updated: '14:05', data: { empty: '', unpriced: '', priceLine: '價目依 Anthropic 官方公開定價', periods: [{ key: 'today', label: '今天', cost: '$1.20', tokens: '12 萬', messages: 8, detail: '輸入 10 萬、輸出 2 萬', models: [{ model: 'claude-opus-4-5', tokens: '12 萬', cost: '$1.20' }] }] } }
const state = () => ({
  devices: [dev('H', { self: true }), dev('P')],
  accounts: { allowSwitch: false, current: null, autoNote: '', msg: '' },
  known: { peers: [], busy: false },
  quotaReaders: { extraDirs: [], status: {}, minimax: [], minimaxSupported: false, grokInstalled: false, agyInstalled: false, busy: false, msg: '' },
  taskMgr: { rows: [], known: [], loaded: true, empty: '', error: '', busy: false, tree: [] },
  bridge: { compactHandoff: false, compactHandoffN: 2, screenWatch: true, permPhone: true, busy: false, error: '' },
  notify: {}, nowPlaying: { on: false }, log: [], version: '1', usage,
  upd: { checking: false, installing: false, status: { tone: '', head: '', lines: [] } },
})

const page = async (props, run) => {
  const m = mountComponent(SettingsPanel, { meAv: '', st: state(), catKey: 'devices', ...props })
  try { await settle(m); await run(m) } finally { m.unmount() }
}
const acts = m => (m.emitted('act') ?? []).map(a => a[0])

test('用量頁把借用前一版價格的模型寫出來', async () => {
  const st = state()
  st.usage = { ...usage, data: { ...usage.data, borrowed: '先用同系列前一版的價格估：claude-opus-5-9' } }
  await page({ st, dev: 'H', layout: 'split', caps: capsDesktop }, async m => {
    await m.trigger(m.find('.dv-usage-tab'), 'click')
    await settle(m)
    assert.ok(m.container.textContent.includes('先用同系列前一版的價格估：claude-opus-5-9'))
  })
})

for (const layout of ['split', 'stack']) {
  test(`#5864 ${layout}：這台自己的設備頁，「用量」分頁在「授權」右邊；按下去換成用量內容並重讀一次，詳情收起來`, async () => {
    await page({ dev: 'H', layout, caps: capsDesktop }, async m => {
      assert.deepEqual(tabs(m), ['工作管理員', '詳情', '授權', '用量'])
      assert.ok(!m.container.textContent.includes('不是帳單'), '沒按之前不顯示用量內容')
      await m.trigger(m.find('.dv-usage-tab'), 'click')
      await settle(m)
      assert.deepEqual(acts(m).filter(a => a === 'usage-refresh'), ['usage-refresh'], '打開分頁就讀一次')
      const text = m.container.textContent
      for (const w of ['重新整理', '更新於 14:05', '今天', '約 $1.20', 'claude-opus-4-5', '不是帳單']) assert.ok(text.includes(w), `用量內容少了「${w}」`)
      assert.equal(m.find('.dv-usage-tab').getAttribute('aria-pressed'), 'true')
      assertNoEl(m, layout === 'split' ? '.dvid-actions' : '.m-dv-info', '詳情的內容不同時顯示')
      await m.trigger(m.findAll('.dv-tabs button').find(b => b.textContent.trim() === '詳情'), 'click')
      await settle(m)
      assert.ok(!m.container.textContent.includes('不是帳單'), '回詳情就不再顯示用量')
    })
  })

  test(`#5864 ${layout}：看別台設備時沒有「用量」分頁`, async () => {
    await page({ dev: 'P', layout, caps: capsDesktop }, async m => {
      assert.ok(!tabs(m).includes('用量'), tabs(m).join('、'))
      assertNoEl(m, '.dv-usage-tab', '別台設備不放用量分頁')
    })
  })

  test(`#5864 ${layout}：讀不到本機 Claude 記錄的平台（網頁）自己那台也沒有「用量」分頁`, async () => {
    await page({ dev: 'H', layout, caps: capsWeb }, async m => {
      assertNoEl(m, '.dv-usage-tab', tabs(m).join('、'))
    })
  })
}

test('#5864 手機看自己那台沒有「用量」分頁', async () => {
  await page({ dev: 'H', layout: 'stack', phone: true }, async m => {
    assertNoEl(m, '.dv-usage-tab', tabs(m).join('、'))
  })
})

const probeSlots = { usage: () => globalThis.Vue.h('i', { class: 'probe-usage' }, '用量內容') }
const detail = props => mountComponent(AsnDeviceDetail, { dev: dev('W'), ...props }, { slots: probeSlots })

for (const layout of ['split', 'stack']) {
  test(`#5864 ${layout}：設備詳情元件沒開用量分頁時，沒有那顆鈕，指定「用量」窗格也只回到詳情`, () => {
    const m = detail({ layout, pane: 'usage' })
    try {
      assert.ok(!tabs(m).includes('用量'))
      assertNoEl(m, '.probe-usage', '沒開用量分頁就不放用量插槽')
      assert.ok(m.find(layout === 'split' ? '.dvid-actions' : '.m-dv-info'), '回到詳情')
    } finally { m.unmount() }
  })

  test(`#5864 ${layout}：設備詳情元件開了用量分頁：鈕排在「授權」後面，按下發出 pane=usage，窗格只放用量插槽`, async () => {
    const m = detail({ layout, usageTab: true, pane: 'usage' })
    try {
      assert.deepEqual(tabs(m), ['詳情', '授權', '用量'])
      assert.ok(m.find('.probe-usage'))
      assertNoEl(m, layout === 'split' ? '.dvid-actions' : '.m-dv-info', '用量窗格不同時放詳情')
      await m.trigger(m.find('.dv-usage-tab'), 'click')
      assert.deepEqual(m.emitted('pane').at(-1), ['usage'])
    } finally { m.unmount() }
  })
}
