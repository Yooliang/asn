import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

globalThis.__TAURI__ = {
  core: {
    invoke: async cmd => {
      if (cmd === 'auth_status') return { signed_in: true, email: 'a@example.com' }
      if (cmd === 'auth_other_account_auto_get') return true
      return null
    },
  },
}
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { SETTING_CATS, catByKey, catSummary, normalizeCatKey } = await import('../../ui/lib/settings/settings-cats.mjs')
const { CAT_NEEDS, catsFor } = await import('../../ui/lib/settings/setting-needs.mjs')
const { ADVANCED_KEY, ADVANCED_TEXT, ADVANCED_VENDORS, advancedKey, advancedCliName, advancedToolHead, advancedTools, advancedVendor } = await import('../../ui/lib/settings/advanced.mjs')
const { MODEL_CATALOG } = await import('../../ui/lib/launch/model-catalog.mjs')
const { panelItem, panelTitle } = await import('../../ui/lib/settings/panels.mjs')
const { narrowPanelProps } = await import('../../ui/lib/roster/narrow-settings.mjs')
const { createNarrowGoto } = await import('../../ui/lib/roster/narrow-goto.mjs')
const { capsDesktop } = await import('../../ui/shells/caps-desktop.mjs')

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const textOf = m => m.container.textContent

const row = (id, label, installed = true) => ({
  id, label, installed, version: installed ? `${label}-1.0` : '', installHint: installed ? '' : `先安裝 ${label}`,
  view: { latest: { kind: 'ok', text: '已是最新版' }, login: { kind: 'in', text: `${label} 已登入` } },
})
const TOOLS = [row('claude', 'Claude'), row('codex', 'Codex'), row('gemini', 'Gemini', false), row('grok', 'Grok'), row('deepseek', 'DeepSeek'), row('minimax', 'MiniMax'), row('pi', 'pi')]
const CLAUDE_INSTALL = { ...TOOLS[0], install: { toolId: 'claude', showButton: true, liveKind: 'update', label: '進行更新' } }
const stOf = (over = {}) => ({
  devices: [], myAccounts: null, bridge: null, accounts: { list: [], current: null, busy: false, msg: '' }, piSetup: null,
  closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null,
  launch: { tools: TOOLS, checking: false, maxPerHour: 6, claudeRemoteControl: false, cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '' }, ...over,
})
const desk = (catKey, over) => mountComponent(SettingsPanel, { st: stOf(over), catKey, meAv: '' })
const toolNames = m => m.findAll('.launch-set .asn-row-label').map(e => e.textContent.trim())

test('#5998 工具清單裡每一家都有自己的進階設定頁，一家一列，不會有工具找不到頁', () => {
  for (const m of MODEL_CATALOG) {
    assert.ok(advancedVendor(m.id), `${m.label} 沒有進階設定頁`)
    assert.deepEqual(advancedTools(TOOLS, m.id).map(t => t.id), [m.id], m.id)
  }
  assert.deepEqual(ADVANCED_VENDORS.map(v => v.key).sort(), MODEL_CATALOG.map(m => m.id).sort())
  assert.deepEqual(advancedTools(null, 'claude'), [])
  assert.deepEqual(advancedTools(TOOLS, 'nope'), [])
})

test('#5998 電腦：每一家的進階設定頁最上面是那一家的安裝與登入狀態，只列那一家', async () => {
  for (const t of TOOLS) {
    const m = desk(advancedKey(t.id))
    try {
      await settle(m)
      assert.deepEqual(toolNames(m), ['版本與登入'], t.id)
      assert.ok(textOf(m).includes(advancedCliName(t.id)), t.id)
      assert.ok(m.find('.launch-set .asn-sec-title').textContent.includes(advancedToolHead(t.id)), t.id)
      assert.ok(textOf(m).includes(t.installed ? t.view.login.text : t.installHint), t.id)
      assert.ok(!textOf(m).includes(ADVANCED_TEXT.phoneTools), t.id)
      const slot = m.find('.launch-set')
      const page = m.container.querySelector('.dv-set')
      assert.equal(page.children[1], slot, `${t.id} 工具那一段排在返回鈕下面第一個`)
    } finally { m.unmount() }
  }
})

test('#5998 電腦：重新檢查、進行安裝在各家頁送原本的指令', async () => {
  const m = desk(advancedKey('claude'), { launch: { ...stOf().launch, tools: [CLAUDE_INSTALL, ...TOOLS.slice(1)] } })
  try {
    await m.trigger(m.findByText('重新檢查'), 'click')
    await m.trigger(m.find('.launch-act'), 'click')
    assert.deepEqual(m.emitted('act'), [['launch-recheck', undefined], ['launch-install-ask', { toolId: 'claude', kind: 'update' }]])
  } finally { m.unmount() }
  const codex = desk(advancedKey('codex'), { launch: { ...stOf().launch, tools: [CLAUDE_INSTALL, ...TOOLS.slice(1)], checking: true } })
  try {
    assertNoEl(codex, '.launch-act', '進行安裝只在 Claude 那一頁')
    assert.equal(codex.findByText('正在檢查…').disabled, true)
  } finally { codex.unmount() }
})

test('#5998 電腦：讀不到工具狀態時各家頁寫讀不到，不是空白', () => {
  const m = desk(advancedKey('grok'), { launch: undefined })
  try {
    assertNoEl(m, '.launch-set')
    assert.ok(textOf(m).includes(ADVANCED_TEXT.unread))
  } finally { m.unmount() }
})

test('#5998 手機：各家頁沒有工具狀態；Codex、Gemini、Grok 寫去各台電腦看', async () => {
  for (const v of ADVANCED_VENDORS) {
    const m = mountComponent(SettingsPanel, { st: stOf(), meAv: '', ...narrowPanelProps({ kind: 'setting', cat: advancedKey(v.key) }, { phone: true }) })
    try {
      await settle(m)
      assertNoEl(m, '.launch-set', v.key)
      assert.equal(textOf(m).includes(ADVANCED_TEXT.phoneTools), !['claude', 'pi'].includes(v.key), v.key)
    } finally { m.unmount() }
  }
})

test('#5998 啟動設定整類拿掉：分類、能力表、電腦的類別、畫面都沒有', () => {
  assert.equal(SETTING_CATS.some(c => c.key === 'launch'), false)
  assert.equal(SETTING_CATS.some(c => c.title === '啟動設定'), false)
  assert.equal(Object.hasOwn(CAT_NEEDS, 'cat.launch'), false)
  assert.equal(catsFor(capsDesktop, SETTING_CATS.map(c => c.key)).includes('launch'), false)
  assert.doesNotMatch(read('ui/lib/settings/settings-panel.mjs'), /catKey === 'launch'/)
})

test('#5998 舊分類鍵 launch 導到進階設定清單：分類、標題、摘要、設定頁、窄版都不開空頁', async () => {
  assert.equal(normalizeCatKey('launch'), ADVANCED_KEY)
  assert.equal(catByKey('launch').key, ADVANCED_KEY)
  assert.equal(catSummary('launch'), catSummary(ADVANCED_KEY))
  assert.ok(panelItem('setting', 'launch'))
  assert.equal(panelTitle('setting', 'launch'), '設定：進階設定')
  const m = desk('launch')
  try {
    assert.deepEqual(m.findAll('li.dv-row[data-adv]').map(li => li.getAttribute('data-adv')), ADVANCED_VENDORS.map(v => v.key))
    assertNoEl(m, '.launch-set')
  } finally { m.unmount() }
  const opened = []
  const go = createNarrowGoto({ column: () => 'list', back: () => {}, settled: async () => {}, fourth: { whenIdle: f => f(), open: p => opened.push(p) }, st: {}, setSt: () => {}, openWide: () => {}, showNoticeTab: () => {}, shown: async () => {} })
  await go.panel('setting', 'launch')
  assert.deepEqual(opened, [{ kind: 'setting', cat: ADVANCED_KEY }])
})

test('#5998 接線：打開進階設定任一家時查一次工具狀態；不再看舊的啟動設定鍵', () => {
  const js = read('ui/pages/list/list.js')
  assert.match(js, /if \(advancedVendorOf\(k\)\) void refreshCliStatus\(false\)/)
  assert.doesNotMatch(js, /=== 'launch'\) void refreshCliStatus/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /<template #tools="\{ vendor \}">/)
})

test('#1917 電腦：DeepSeek、MiniMax 裝了官方程式，那一頁有「開登入網頁」；別家沒有', async () => {
  const { createOwnLogin } = await import('../../ui/lib/launch/own-login.mjs')
  const ownLogin = { ...createOwnLogin().state, id: 'deepseek', kind: 'fail', text: '登入網頁沒有打開' }
  const m = desk(advancedKey('deepseek'), { ownLogin })
  try {
    await m.trigger(m.findByText('開登入網頁'), 'click')
    assert.deepEqual(m.emitted('act'), [['own-login', 'deepseek']])
    assert.ok(textOf(m).includes('登入網頁沒有打開'))
  } finally { m.unmount() }
  const minimax = desk(advancedKey('minimax'), { ownLogin })
  try {
    await minimax.trigger(minimax.findByText('開登入網頁'), 'click')
    assert.deepEqual(minimax.emitted('act'), [['own-login', 'minimax']])
    assert.ok(!textOf(minimax).includes('登入網頁沒有打開') && !textOf(minimax).includes('金鑰'), '別家的結果不寫在這一頁；它只能用帳號登入')
  } finally { minimax.unmount() }
  const grok = desk(advancedKey('grok'), { ownLogin })
  try { assert.ok(!textOf(grok).includes('開登入網頁')) } finally { grok.unmount() }
})
