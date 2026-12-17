import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { LOGOUT_CANCEL_LABEL, LOGOUT_PHONE_NOTE, phaseText } from '../../ui/lib/account/login.mjs'

const calls = []
let reloads = 0
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      return cmd === 'auth_status' ? { signed_in: true } : null
    },
  },
}
const { LogoutPanel } = await import('../../ui/lib/account/login-panel.mjs')

test('#4173 手機（沒有開機自動啟動）按登出：先原位確認、按第一下不登出，確認後才登出並重載', async () => {
  calls.length = 0
  reloads = 0
  const m = mountComponent(LogoutPanel, { autostart: false }, { globals: { location: { reload: () => { reloads += 1 } } } })
  try {
    const btn = await waitFor(() => m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出'), { what: '登出鈕出現' })
    await m.trigger(btn, 'click')
    const confirm = m.find('.asn-confirm')
    assert.ok(confirm, '出現原位確認')
    assertNoEl(m, '[role=alertdialog]', '手機不問「登出並關閉」')
    assert.equal(confirm.querySelector('.asn-confirm-text').textContent.trim(), LOGOUT_PHONE_NOTE)
    assert.match(LOGOUT_PHONE_NOTE, /這支手機/)
    assert.doesNotMatch(LOGOUT_PHONE_NOTE, /這台電腦/)
    assert.match(LOGOUT_PHONE_NOTE, /不再收到通知/)
    assert.doesNotMatch(LOGOUT_PHONE_NOTE, /繼續收發信/)
    assert.deepEqual(m.findAll('button', confirm).map(b => b.textContent.trim()), [LOGOUT_CANCEL_LABEL, '登出'], '取消在左、登出在右')
    assert.deepEqual(calls.filter(([c]) => c === 'auth_logout'), [], '按第一下還沒登出')
    assert.equal(reloads, 0, '按第一下還沒重載')
    await m.trigger(m.findByText('登出', 'button', confirm), 'click')
    await waitFor(() => reloads === 1, { what: '登出後重載' })
    assert.deepEqual(calls.filter(([c]) => c === 'auth_logout'), [['auth_logout', { stop: false }]])
  } finally { m.unmount() }
})

test('#4173 手機登出確認按取消：回原狀、不登出', async () => {
  calls.length = 0
  reloads = 0
  const m = mountComponent(LogoutPanel, { autostart: false }, { globals: { location: { reload: () => { reloads += 1 } } } })
  try {
    const btn = await waitFor(() => m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出'), { what: '登出鈕出現' })
    await m.trigger(btn, 'click')
    const confirm = m.find('.asn-confirm')
    assert.ok(confirm, '出現原位確認')
    await m.trigger(m.findByText(LOGOUT_CANCEL_LABEL, 'button', confirm), 'click')
    assertNoEl(m, '.asn-confirm', '取消後確認收起來')
    assert.ok(m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出'), '取消後登出鈕回來')
    assert.deepEqual(calls.filter(([c]) => c === 'auth_logout'), [], '取消沒有登出')
    assert.equal(reloads, 0, '取消沒有重載')
  } finally { m.unmount() }
})

test('#3186 手機登入中的字樣講手機、提醒自己切回來；電腦版文字不變', () => {
  assert.equal(phaseText('setting', '', 'phone'), '登入完成，正在設定這支手機…')
  assert.match(phaseText('waiting', 'google', 'phone'), /請自己切回來/)
  assert.equal(phaseText('setting'), '登入完成，正在設定這台電腦…')
  assert.doesNotMatch(phaseText('waiting', 'google'), /切回來/)
})

test('#3186 手機載共用的登入與引導頁：走外殼的視窗接法、建好節點請外殼重開、沒有「暫時不登入」', () => {
  const login = jsSource('ui/pages/login/login.js'), onboard = jsSource('ui/pages/onboard/onboard.js')
  assert.ok(login.includes('initShellFrame as initFrame') && onboard.includes('initShellFrame as initFrame'))
  assert.ok(login.includes('const canSkip = !isPhone && info.can_skip_login === true'))
  assert.match(login, /next\.action === 'wait' && isPhone[\s\S]{0,200}bridge\.relaunch\(\)/)
  assert.ok(onboard.includes('phone: isPhone'), '改名走手機自己的指令')
  assert.ok(onboard.includes('if (piLocalApi) connect.value = true; else return finish()'), '沒有本機工具的平台跳過連接工具那一步')
})

test('#3186 清單頁在手機上：重新登入開設定的「個人」（返回鍵回得來），補送設備名走手機指令', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.ok(list.includes("const goLoginHere = isPhone ? () => narrowGoto.panel('setting', 'me') : goLogin"))
  assert.ok(list.includes('{ node: info.node, phone: isPhone, notify: pageResult }'))
})
