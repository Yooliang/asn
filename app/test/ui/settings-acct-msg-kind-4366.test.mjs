import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'

const lineOf = (msg, msgKind) => {
  const m = mountComponent(SettingsPanel, { st: { devices: [], accounts: { list: [], current: null, busy: false, msg, msgKind, allowSwitch: true } }, catKey: 'accounts', meAv: '' })
  try {
    const p = [...m.container.querySelectorAll('.dv-acctnotes p.asn-status')].find(e => e.textContent.trim() === msg)
    return p ? [...p.classList].find(c => c.startsWith('k-')) : ''
  } finally { m.unmount() }
}

test('#4366 設定頁帳號區上方的動作結果行：成功畫成功行、失敗畫成失敗行（種類讀 msgKind）', () => {
  assert.equal(lineOf('已切換到 a@x.test', 'ok'), 'k-ok')
  assert.equal(lineOf('切換失敗：壞了', 'fail'), 'k-fail')
})

test('#4366 沒有結果時不畫這一行', () => {
  assert.equal(lineOf('', ''), '')
})
