import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { accountDeviceRows } from '../../ui/lib/account/account-roster.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'

const MAIL = 'b@x.test'
const machine = ({ failed = false, local = true } = {}) => {
  const st = { failed, asked: [] }
  const invoke = async cmd => {
    st.asked.push(cmd)
    if (cmd === 'claude_accounts_list') return [{ email: MAIL, plan: 'max', current: true }]
    if (cmd === 'claude_login_failed') { if (st.failed instanceof Error) throw st.failed; return st.failed }
    return null
  }
  return { st, ui: createAccountsUi({ invoke, reactive: o => o, sleep: async () => {}, log: () => {}, local }) }
}
const rowOf = state => {
  const devices = buildDeviceTree({
    friends: [{ node: 'S', device: '本機', engine: 'claude', kind: 'pc' }], nodeOrder: ['S'], selfNode: 'S', now: 0,
    self: { claude: state.list.map(a => (a.current && state.loginFailed ? { ...a, login_failed: true } : a)) },
  })
  const row = accountDeviceRows(devices, 'claude', MAIL, [], { now: 0 })[0]
  return [row.state, row.relogin]
}

test('#7526 切完帳號之後才失效，重讀登入狀態就有重新登入，登入好了就收掉', async () => {
  const { st, ui } = machine()
  await ui.refresh()
  assert.deepEqual(rowOf(ui.state), ['current', undefined])
  st.failed = true
  for (let i = 0; i < 3; i++) { await ui.refreshLogin(); assert.deepEqual(rowOf(ui.state), ['relogin', 'local'], '重讀幾次都在') }
  st.failed = false
  await ui.refreshLogin()
  assert.deepEqual(rowOf(ui.state), ['current', undefined])
})

test('#7526 只重讀登入狀態，不連帳號清單一起讀；讀不到不說失效；手機不讀本機的', async () => {
  const { st, ui } = machine({ failed: true })
  await ui.refreshLogin()
  assert.deepEqual(st.asked, ['claude_login_failed'])
  st.failed = new Error('沒有這個指令')
  await ui.refreshLogin()
  assert.equal(ui.state.loginFailed, false)
  const phone = machine({ failed: true, local: false })
  await phone.ui.refreshLogin()
  assert.deepEqual([phone.st.asked, phone.ui.state.loginFailed], [[], false])
})

test('#7526 打開設備與帳號就重讀，開著時每 15 秒再讀', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /watch\(devicesOpen, on => \{ if \(on\) void accounts\.refreshLogin\(\) \}\)/)
  assert.match(src, /setInterval\(\(\) => \{ if \(devicesOpen\(\) && listSeen\(\)\) void accounts\.refreshLogin\(\) \}, NOTICE_POLL_MS\)/)
})

test('#7526 整份重讀時登入狀態一起重讀：重新登入好了，按重讀就收掉', async () => {
  const { st, ui } = machine({ failed: true })
  await ui.refresh()
  assert.deepEqual(rowOf(ui.state), ['relogin', 'local'])
  st.failed = false
  await ui.refresh()
  assert.deepEqual(rowOf(ui.state), ['current', undefined])
})
