import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MODEL_CATALOG, modelUiRow } from '../../ui/lib/partner/partner.mjs'
import { toolStatusView } from '../../ui/lib/launch/tool-status.mjs'
import { mountComponent } from '../helpers/render.mjs'
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')

const CLAUDE = MODEL_CATALOG.find(m => m.id === 'claude')
const stateOf = (tool, checking) => ({
  devices: [], accounts: { rows: [], state: {} },
  launch: { checking, tools: [{ ...modelUiRow(CLAUDE, tool), view: toolStatusView(undefined, checking), install: null }] },
})

async function page(tool) {
  let st = null
  const m = mountComponent(SettingsPanel, Vue => ({ meAv: '', catKey: 'advanced:claude', st: (st = Vue.reactive(stateOf(tool, false))) }))
  await m.nextTick()
  const note = () => m.find('.launch-set .launch-state')?.textContent.trim() ?? null
  const setChecking = async on => { st.launch.checking = on; await m.nextTick() }
  return { m, note, setChecking }
}

test('#7097 這台電腦的工具沒查到：寫「暫時查不到」；按重新檢查期間寫「檢查中…」，再失敗又回來', async () => {
  const p = await page(undefined)
  try {
    assert.match(p.note(), /^暫時查不到.*重新檢查/)
    await p.setChecking(true)
    assert.equal(p.note(), '檢查中…')
    await p.setChecking(false)
    assert.match(p.note(), /^暫時查不到/)
  } finally { p.m.unmount() }
})

test('#7097 查到了、真的沒裝：寫安裝說明；裝好的照舊寫版本', async () => {
  const none = await page({ id: 'claude', binary_found: false, install_blurb: '到官網下載安裝' })
  try {
    assert.match(none.note(), /^ASN 還不能替你安裝 Claude Code，請到 Anthropic 官網/)
    await none.setChecking(true)
    assert.match(none.note(), /^ASN 還不能替你安裝 Claude Code，請到 Anthropic 官網/)
  } finally { none.m.unmount() }
  const ok = await page({ id: 'claude', binary_found: true, version: '2.0.31', install_blurb: '' })
  try {
    assert.equal(ok.note(), null)
    assert.equal(ok.m.find('.launch-set .launch-ver').textContent, '2.0.31')
  } finally { ok.m.unmount() }
})
