import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { clampCompactN, clampCompactQuota } from '../../ui/lib/settings/compact-handoff.mjs'
import { clampMaxPerHour } from '../../ui/lib/launch/launch-prefs.mjs'
import { numberBoxValue } from '../../ui/lib/settings/number-box.mjs'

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

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const N = '壓縮幾次', QUOTA = '總額度用到幾趴以前仍自動交接'
const bridgeOf = () => ({ compactHandoff: true, compactN: 3, compactQuotaPct: 98, screenWatch: true, permPhone: true, autoResume: true, remoteLaunch: true, busy: false, error: '' })
const launchOf = () => ({ tools: [], checking: false, maxPerHour: 6, claudeRemoteControl: false, cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '' })

async function claudePage(t) {
  let st = null
  const m = mountComponent(SettingsPanel, V => ({ catKey: 'advanced:claude', meAv: '', st: st = V.reactive({ devices: [], myAccounts: null, bridge: bridgeOf(), accounts: { list: [], current: null, busy: false, msg: '', mod: null }, closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null, launch: launchOf() }) }))
  t.after(() => m.unmount())
  await settle(m)
  return { m, st, box: label => m.find(`input[aria-label="${label}"]`) }
}

async function securityPage(t) {
  let st = null
  const m = mountComponent(SettingsPanel, V => ({ catKey: 'security', caps: capsDesktop, st: st = V.reactive({ launch: launchOf(), bridge: null, accounts: null }) }))
  t.after(() => m.unmount())
  await settle(m)
  return { m, st, box: () => m.find('.launch-max input') }
}

test('#8029 空白、只有空格都回原本的數字；有打字才拉回範圍內', () => {
  for (const clamp of [clampCompactN, clampCompactQuota, clampMaxPerHour]) {
    assert.equal(numberBoxValue('', 7, clamp), 7)
    assert.equal(numberBoxValue('   ', 7, clamp), 7)
    assert.equal(numberBoxValue(undefined, 7, clamp), 7)
  }
  assert.deepEqual(['1', '11', '4.6'].map(v => numberBoxValue(v, 3, clampCompactN)), [2, 10, 5])
  assert.deepEqual(['0', '120', '90'].map(v => numberBoxValue(v, 98, clampCompactQuota)), [50, 99, 90])
})

test('#8029 進階設定兩格：清空就離開，不存、框回到原本的數字', async t => {
  const { m, box } = await claudePage(t)
  for (const [label, was] of [[QUOTA, '98'], [N, '3']]) {
    await m.trigger(box(label), 'input', { value: '' })
    await m.trigger(box(label), 'change', { value: '' })
    await m.trigger(box(label), 'blur')
    assert.equal(box(label).value, was, `${label}：清空離開要回到 ${was}`)
  }
  assert.deepEqual(m.emitted('act'), [], '清空不能偷偷存成最小值')
})

test('#8029 進階設定兩格：打超過範圍的照舊拉回範圍內再存，沒變就不存', async t => {
  const { m, box } = await claudePage(t)
  await m.trigger(box(QUOTA), 'change', { value: '120' })
  await m.trigger(box(QUOTA), 'change', { value: '10' })
  await m.trigger(box(N), 'change', { value: '1' })
  await m.trigger(box(N), 'change', { value: '3' })
  assert.deepEqual(m.emitted('act'), [['bridge-compact-quota', 99], ['bridge-compact-quota', 50], ['bridge-compact-n', 2]])
  assert.equal(box(QUOTA).value, '98', '還沒存成功之前顯示原本的數字')
})

test('#8029 打到一半遇到背景更新，打的字還在；離開後才換回存檔的數字', async t => {
  const { m, st, box } = await claudePage(t)
  await m.trigger(box(QUOTA), 'input', { value: '8' })
  await m.trigger(box(N), 'input', { value: '5' })
  st.bridge = { ...st.bridge, error: '背景更新' }
  await settle(m)
  assert.ok(m.container.textContent.includes('背景更新'), '畫面真的重畫了')
  assert.equal(box(QUOTA).value, '8')
  assert.equal(box(N).value, '5')
  await m.trigger(box(QUOTA), 'input', { value: '85' })
  await m.trigger(box(QUOTA), 'change')
  assert.deepEqual(m.emitted('act'), [['bridge-compact-quota', 85]])
  await m.trigger(box(N), 'blur')
  st.bridge = { ...st.bridge, error: '' }
  await settle(m)
  assert.equal(box(N).value, '3', '沒按確定就離開，背景更新後回到存檔的數字')
})

test('#8029 安全性頁每小時上限：清空不存；打到一半遇到背景更新，打的字還在', async t => {
  const { m, st, box } = await securityPage(t)
  await m.trigger(box(), 'input', { value: '' })
  await m.trigger(box(), 'change', { value: '' })
  assert.equal(box().value, '6')
  await m.trigger(box(), 'input', { value: '1' })
  st.launch = { ...st.launch, msg: '背景更新' }
  await settle(m)
  assert.equal(box().value, '1')
  await m.trigger(box(), 'input', { value: '12' })
  await m.trigger(box(), 'change')
  assert.deepEqual(m.emitted('act').filter(([op]) => op === 'launch-max'), [['launch-max', 12]])
})
