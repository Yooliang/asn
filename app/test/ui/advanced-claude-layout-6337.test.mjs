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
const { ADVANCED_TEXT, advancedCliName, advancedToolHead } = await import('../../ui/lib/settings/advanced.mjs')
const { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } = await import('../../ui/lib/settings/other-account-auto.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const BRIDGE = { compactHandoff: true, compactN: 4, compactQuotaPct: 98, screenWatch: false, permPhone: true, busy: false, error: '' }
const TOOL = { id: 'claude', label: 'Claude', installed: true, version: '2.0.31', installHint: '', view: { latest: { kind: 'ok', text: '已是最新版' }, login: { kind: 'in', text: '已登入' } } }
const st = { devices: [], myAccounts: null, bridge: BRIDGE, accounts: { list: [], current: null, busy: false, msg: '', mod: null }, closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null, launch: { tools: [TOOL], checking: false, maxPerHour: 6, cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '', claudeRemoteControl: false } }

test('#6337 工具名稱寫明是哪一套命令列工具', () => {
  assert.equal(advancedCliName('claude'), 'Claude Code 命令列工具')
  assert.equal(advancedToolHead('claude'), 'Claude Code 命令列工具：安裝與登入')
  assert.equal(advancedToolHead('codex'), 'Codex 命令列工具：安裝與登入')
  assert.equal(advancedToolHead('gemini'), 'Gemini 命令列工具：安裝與登入')
  assert.equal(advancedToolHead('grok'), 'Grok 命令列工具：安裝與登入')
  assert.equal(advancedToolHead('pi'), 'pi 命令列工具：安裝與登入')
  assert.equal(advancedCliName('nope'), '命令列工具')
})

test('#6337 Claude 頁：安裝區段與下方同一套版型、交接區段改名加範圍小字、長說明收進說明鈕', async () => {
  const m = mountComponent(SettingsPanel, { st, catKey: 'advanced:claude', meAv: '' })
  try {
    await settle(m)
    const titles = m.findAll('.asn-sec-title').map(e => e.textContent.trim())
    assert.ok(titles.some(t => t.includes('Claude Code 命令列工具：安裝與登入') && t.includes(ADVANCED_TEXT.scopeLocal)), titles.join('｜'))
    assert.ok(titles.some(t => t.includes(ADVANCED_TEXT.handoff) && t.includes(ADVANCED_TEXT.scopeLocal)), titles.join('｜'))
    assert.ok(titles.some(t => t.includes(ADVANCED_TEXT.accountHead) && t.includes(ADVANCED_TEXT.scopeAccount)), titles.join('｜'))
    assert.ok(!titles.some(t => t === '這台電腦' || t === '安裝與登入狀態'), titles.join('｜'))
    const toolRow = m.find('.launch-set .asn-row')
    assert.equal(toolRow.querySelector('.asn-row-label').textContent.trim(), '版本與登入')
    for (const text of ['2.0.31', '已是最新版', '已登入', '重新檢查']) assert.ok(toolRow.textContent.includes(text), text)
    const text = m.container.textContent
    for (const long of [OTHER_ACCOUNT_AUTO_NOTE, '用量到 80% 時', 'ASN 會定時看夥伴視窗的畫面', '夥伴停著等你選的時候']) {
      assert.ok(!text.includes(long), `長說明不直接顯示：${long}`)
    }
    const helps = m.findAll('button.asn-help')
    assert.ok(helps.length >= 5, `說明鈕數量 ${helps.length}`)
    for (const [label, note] of [['換帳號後自動選繼續說明', OTHER_ACCOUNT_AUTO_NOTE], ['總額度用到說明', '用量到 80% 時'], ['夥伴卡住時跳提示說明', 'ASN 會定時看夥伴視窗的畫面'], ['權限框傳到其他設備說明', '夥伴停著等你選的時候'], ['遠端控制（Remote Control，/rc）說明', '只管這台之後新開或重開的 Claude 夥伴']]) {
      const help = helps.find(b => b.getAttribute('aria-label') === label)
      assert.ok(help, label)
      await m.trigger(help, 'click')
      assert.ok(m.container.textContent.includes(note), label)
    }
  } finally { m.unmount() }
})
