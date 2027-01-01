import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SERVER_BUSY_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } from '../../ui/lib/settings/other-account-auto.mjs'

const calls = []
const server = { signedIn: true, value: true, statusFail: '', readFail: '', saveFail: '' }
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'auth_status') { if (server.statusFail) throw new Error(server.statusFail); return { signed_in: server.signedIn, email: 'a@example.com' } }
      if (cmd === 'auth_account_info') return { email: 'a@example.com', owner_name: '小明', created: '', node_count: 1, this_node_mine: true }
      if (cmd === 'auth_other_account_auto_get') { if (server.readFail) throw server.readFail; return server.value }
      if (cmd === 'auth_other_account_auto_set') { if (server.saveFail) throw server.saveFail; return args.on }
      return null
    },
  },
}
const { ROSTER_TEXT } = await import('../../ui/lib/account/account-roster.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')
const { AsnProfilePanel } = await import('../../ui/parts/profile-panel.mjs')
const { AsnOtherAccountAuto } = await import('../../ui/parts/other-account-auto.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const ACCT = { list: [], current: null, busy: false, msg: '', allowSwitch: true }
const mountDesk = catKey => mountComponent(SettingsPanel, { st: { devices: [], accounts: ACCT, myAccounts: null, avBusy: false, voice: { cfg: {} } }, catKey, meAv: '', profileApi: authApi })
const mountNarrow = catKey => mountComponent(SettingsPanel, { st: { devices: [], accounts: ACCT, myAccounts: null, avBusy: false, voice: { cfg: {} } }, catKey, meAv: '', layout: 'stack', profileApi: authApi })
const reset = (over = {}) => { calls.length = 0; Object.assign(server, { signedIn: true, value: true, statusFail: '', readFail: '', saveFail: '' }, over) }
const boxOf = m => m.find(`button[role="switch"][aria-label="${OTHER_ACCOUNT_AUTO_LABEL}"]`)
const has = (m, sel) => m.find(sel) !== null

test('#2915／#2923 電腦 Claude 頁：帳號清單讀不到時開關照樣在，值照後台；按了存進後台', async () => {
  reset()
  const m = mountDesk('advanced:claude')
  try {
    await settle(m)
    const box = boxOf(m)
    assert.ok(box !== null, '開關在進階設定的 Claude 頁')
    assert.equal(box.getAttribute('aria-checked'), 'true')
    assert.equal(box.disabled, false)
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE), '長說明收進說明鈕（#6337）')
    await m.trigger(m.find('button.asn-help'), 'click')
    assert.ok(m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE), '點說明鈕看得到說明字')
    await m.trigger(box, 'click'); await settle(m)
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_set'), [['auth_other_account_auto_set', { on: false }]])
    assert.equal(box.getAttribute('aria-checked'), 'false')
  } finally { m.unmount() }
})

test('#2915 電腦「個人」頁完全沒有這個開關，也不再去讀它', async () => {
  reset()
  const m = mountDesk('me')
  try {
    await settle(m)
    assert.equal(has(m, '.m-card-av'), true, '前提：走到個人頁')
    assert.equal(boxOf(m) !== null, false, '個人頁沒有這個開關')
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_LABEL))
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE))
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { m.unmount() }
})

test('#2923 電腦帳號頁已經沒有這個開關，也不再去讀它（清單照舊）', async () => {
  reset()
  const m = mountDesk('accounts')
  try {
    await settle(m)
    assert.equal(m.find('.dv-none').textContent, ROSTER_TEXT.noList, '前提：走到帳號頁')
    assert.equal(boxOf(m) !== null, false, '帳號頁沒有這個開關')
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE))
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { m.unmount() }
})

test('#2915 電腦 Claude 頁：沒登入不顯示；問不到登入狀態時仍顯示、變灰並寫原因', async () => {
  reset({ signedIn: false })
  const out = mountDesk('advanced:claude')
  try {
    await settle(out)
    assert.equal(boxOf(out) !== null, false, '沒登入不顯示')
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { out.unmount() }
  reset({ statusFail: '暫時連不上' })
  const bad = mountDesk('advanced:claude')
  try {
    await settle(bad)
    const box = boxOf(bad)
    assert.ok(box !== null, '不能整塊無聲消失')
    assert.equal(box.disabled, true)
    assert.equal(box.getAttribute('aria-checked'), 'false')
    assert.ok(bad.container.textContent.includes('暫時連不上'), '寫出原因')
  } finally { bad.unmount() }
})

test('#7646 Claude 頁：後台回 500 時寫白話，不寫動作名和代碼；讀不到、存不成都一樣', async () => {
  const RAW = 'account_settings HTTP 500 internal'
  for (const over of [{ readFail: RAW }, { statusFail: RAW }, { saveFail: RAW }]) {
    reset(over)
    const m = mountDesk('advanced:claude')
    try {
      await settle(m)
      if (over.saveFail) { await m.trigger(boxOf(m), 'click'); await settle(m) }
      assert.equal(m.find('p.asn-status.k-fail').textContent, SERVER_BUSY_TEXT)
      assert.ok(!m.container.textContent.includes('account_settings'))
    } finally { m.unmount() }
  }
})

const mountPhone = props => mountComponent(AsnOtherAccountAuto, { value: true, ...props })

test('#2915 手機：開關照後台、存不成寫原因，按了把新值交給殼', async () => {
  const m = mountPhone({ msg: '這項設定沒有存成，請稍後再試' })
  try {
    await settle(m)
    const box = m.find('section.asn-sec button[role="switch"]')
    assert.ok(box !== null)
    assert.equal(box.getAttribute('aria-checked'), 'true')
    assert.equal(m.find('section.asn-sec .asn-row-label').textContent.trim(), OTHER_ACCOUNT_AUTO_LABEL)
    assert.ok(m.container.textContent.includes('跟著帳號'), '手機也標範圍（#6337）')
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE), '長說明收進說明鈕')
    assert.equal(m.find('p.asn-status.k-fail').textContent, '這項設定沒有存成，請稍後再試')
    await m.trigger(m.find('button.asn-help'), 'click')
    assert.ok(m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE), '點說明鈕看得到說明字')
    await m.trigger(box, 'click')
    assert.deepEqual(m.emitted('toggle'), [[false]], '交給殼的是新值')
  } finally { m.unmount() }
})

test('#2915 手機：沒登入時不顯示；讀不到值時變灰停在關', async () => {
  reset({ signedIn: false })
  const out = mountNarrow('advanced:claude')
  try {
    await settle(out)
    assert.equal(boxOf(out) !== null, false, '沒登入不顯示')
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { out.unmount() }
  const m = mountPhone({ value: null })
  try {
    await settle(m)
    assert.equal(m.find('button[role="switch"]').disabled, true)
    assert.equal(m.find('button[role="switch"]').getAttribute('aria-checked'), 'false')
  } finally { m.unmount() }
})

test('#2915 手機「個人」頁（共用元件 stack 版面）沒有這個開關', () => {
  const m = mountComponent(AsnProfilePanel, { layout: 'stack', signedIn: true, meAv: 'data:x' })
  try {
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_LABEL))
    assert.equal(has(m, '.m-check'), false)
  } finally { m.unmount() }
})
