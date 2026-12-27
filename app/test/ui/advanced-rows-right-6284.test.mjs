import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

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
const { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } = await import('../../ui/lib/settings/other-account-auto.mjs')
const { SECURITY_TEXT } = await import('../../ui/lib/settings/security.mjs')
const { narrowPanelProps } = await import('../../ui/lib/roster/narrow-settings.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const BRIDGE = { compactHandoff: true, compactN: 4, compactQuotaPct: 98, screenWatch: false, permPhone: true, autoResume: true, remoteLaunch: true, busy: false, error: '' }
const st = { devices: [], myAccounts: null, bridge: BRIDGE, accounts: { list: [], current: null, busy: false, msg: '', mod: { state: 'installed', version: '1.2.3' } }, closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null, launch: { tools: [], maxPerHour: 6, cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '', claudeRemoteControl: false } }
const ROWS = [
  [OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_LABEL],
  ['壓縮', '壓縮'],
  ['近期狀態回報', '近期狀態回報'],
  ['夥伴卡住時跳提示', '夥伴卡住時跳提示'],
  [SECURITY_TEXT.permPhone, SECURITY_TEXT.permPhone],
  [SECURITY_TEXT.remoteControl, SECURITY_TEXT.remoteControl],
]
const rowOf = el => el.closest('.asn-row')
const labelOf = row => row.querySelector(':scope > .asn-row-label').textContent.trim()

test('#6284 電腦 Claude 頁：每個開關在列的右側控制區，左邊是標題、長說明收進說明鈕（#6337）', async () => {
  const m = mountComponent(SettingsPanel, { st, catKey: 'advanced:claude', meAv: '' })
  try {
    await settle(m)
    const switches = m.findAll('button.asn-toggle[role=switch]')
    assert.deepEqual(switches.map(b => b.getAttribute('aria-label')), ROWS.map(r => r[1]), '開關照原本順序')
    for (const [label, aria] of ROWS) {
      const sw = switches.find(b => b.getAttribute('aria-label') === aria)
      assert.ok(sw.parentElement.classList.contains('asn-row-ctl'), aria + ' 放在列的右側控制區')
      assert.equal(sw.textContent.trim(), '', aria + ' 開關本身不帶字，字在左邊的標題')
      assert.equal(labelOf(rowOf(sw)), label, aria + ' 左邊標題')
    }
    const compact = rowOf(switches.find(b => b.getAttribute('aria-label') === '壓縮'))
    assert.ok(compact.querySelector('.asn-row-ctl input[aria-label="壓縮幾次"]'), '次數跟開關同一列')
    const quota = rowOf(m.find('input[aria-label="總額度用到幾趴以前仍自動交接"]'))
    assert.equal(labelOf(quota), '總額度用到')
    assert.ok(quota.querySelector('button.asn-help'), '交接長說明收進說明鈕')
    assert.ok(!quota.textContent.includes('用量到 80% 時'), '列上不直接顯示長說明')
    assert.ok(rowOf(switches.find(b => b.getAttribute('aria-label') === SECURITY_TEXT.remoteControl)).querySelector('button.asn-help'), '遠端控制長說明收進說明鈕')
    const auto = rowOf(switches[0])
    assert.ok(auto.querySelector('button.asn-help'), '換帳號長說明收進說明鈕')
    assert.ok(!auto.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE))
  } finally { m.unmount() }
})

test('#6486 自動交接那一列講明 Claude 視窗和 Grok 會，其他夥伴要自己按', async () => {
  const m = mountComponent(SettingsPanel, { st, catKey: 'advanced:claude', meAv: '' })
  try {
    await settle(m)
    const row = rowOf(m.find('input[aria-label="壓縮幾次"]'))
    row.querySelector('button.asn-help').click()
    await settle(m)
    assert.match(document.body.textContent, /Claude 或 pi 視窗和 Grok 背景夥伴會自動交接。其他夥伴讀不到壓縮次數，要換就自己按「換班接手」/)
  } finally { m.unmount() }
})

test('#6284 手機 Claude 頁：換帳號那一個開關也是標題在左、開關靠右', async () => {
  const m = mountComponent(SettingsPanel, { st, meAv: '', ...narrowPanelProps({ kind: 'setting', cat: 'advanced:claude' }, { phone: true }) })
  try {
    await settle(m)
    const sw = m.find('button.asn-toggle[role=switch]')
    assert.ok(sw.parentElement.classList.contains('asn-row-ctl'))
    assert.equal(sw.textContent.trim(), '')
    assert.equal(labelOf(rowOf(sw)), OTHER_ACCOUNT_AUTO_LABEL)
    assert.ok(rowOf(sw).querySelector('button.asn-help'), '手機換帳號長說明收進說明鈕')
    assert.ok(!rowOf(sw).textContent.includes(OTHER_ACCOUNT_AUTO_NOTE))
  } finally { m.unmount() }
})
