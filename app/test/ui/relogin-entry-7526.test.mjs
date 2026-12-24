import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createAccountsUi, loginScreenIn, selfLoginLost } from '../../ui/lib/account/claude-accounts.mjs'
import { accountDeviceRows } from '../../ui/lib/account/account-roster.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'

const MAIL = 'b@x.test'
function machine({ failed = false, notices = [], local = true } = {}) {
  const st = { failed, notices, asked: [] }
  const invoke = async (cmd, args) => {
    st.asked.push(cmd)
    if (cmd === 'claude_accounts_list') return [{ email: MAIL, plan: 'max', current: true }]
    if (cmd === 'claude_account_switch') return { email: args.email }
    if (cmd === 'claude_login_failed') return st.failed
    if (cmd === 'partner_notices') { if (st.notices instanceof Error) throw st.notices; return st.notices }
    return null
  }
  const ui = createAccountsUi({ invoke, reactive: o => o, sleep: async () => {}, log: () => {}, local, transport: { accountSwitch: async () => {} } })
  return { st, ui }
}
const stuck = [{ name: '夥伴-1', code: 'login' }]
const rowOf = state => {
  const devices = buildDeviceTree({
    friends: [{ node: 'S', device: '本機', engine: 'claude', kind: 'pc' }], nodeOrder: ['S'], selfNode: 'S', now: 0,
    self: { claude: state.list.map(a => (a.current && selfLoginLost(state) ? { ...a, login_failed: true } : a)) },
  })
  return accountDeviceRows(devices, 'claude', MAIL, [], { now: 0 })[0]
}

test('#7526：切完帳號之後才發生的登入失效，重讀一次就看得到重新登入', async () => {
  const { st, ui } = machine()
  await ui.refresh()
  assert.equal(rowOf(ui.state).state, 'current')
  st.failed = true
  await ui.refreshLogin()
  const row = rowOf(ui.state)
  assert.deepEqual([row.state, row.relogin], ['relogin', 'local'])
})

test('#7526：夥伴的終端停在要登入的畫面，不必等第二次錯誤，設定裡就有重新登入', async () => {
  const { ui } = machine({ notices: stuck })
  await ui.refresh()
  assert.equal(ui.state.loginFailed, false)
  assert.deepEqual([rowOf(ui.state).state, rowOf(ui.state).relogin], ['relogin', 'local'])
})

test('#7526：入口一直在，重讀幾次都不會自己消失', async () => {
  const { ui } = machine({ notices: stuck })
  for (let i = 0; i < 4; i++) { await ui.refreshLogin(); assert.equal(selfLoginLost(ui.state), true) }
})

test('#7526：本機重新登入好了，終端還沒動的舊畫面不再算失效；之後又停在登入畫面會再出現', async () => {
  const { st, ui } = machine({ notices: stuck })
  await ui.refreshLogin()
  ui.loginRenewed()
  assert.equal(selfLoginLost(ui.state), false)
  await ui.refreshLogin()
  assert.equal(selfLoginLost(ui.state), false)
  st.notices = []
  await ui.refreshLogin()
  st.notices = stuck
  await ui.refreshLogin()
  assert.equal(selfLoginLost(ui.state), true)
})

test('#7526：重新登入之後又被判定失效，不受舊畫面影響，照樣出現', async () => {
  const { st, ui } = machine({ notices: stuck })
  await ui.refreshLogin()
  ui.loginRenewed()
  st.failed = true
  await ui.refreshLogin()
  assert.equal(selfLoginLost(ui.state), true)
})

test('#7526：切換帳號也算換了登入：切換前就停著的畫面不拿來說新帳號失效', async () => {
  const a = machine({ notices: stuck })
  await a.ui.refresh()
  await a.ui.switchTo(MAIL)
  assert.equal(selfLoginLost(a.ui.state), false)
  const b = machine({ notices: stuck })
  await b.ui.refresh()
  await b.ui.switchRow({ vendor: 'claude', email: MAIL, node: 'S', label: '本機', self: true })
  assert.equal(selfLoginLost(b.ui.state), false)
  const c = machine({ notices: stuck })
  await c.ui.refresh()
  await c.ui.switchRow({ vendor: 'grok', email: MAIL, node: 'S', label: '本機', self: true })
  assert.equal(selfLoginLost(c.ui.state), true)
})

test('#7526：只認要登入的畫面；讀不到畫面時照原本的判定；手機不讀本機的狀態', async () => {
  assert.equal(loginScreenIn([{ name: 'x', code: 'permission' }, null]), false)
  assert.equal(loginScreenIn(null), false)
  const broken = machine({ failed: true, notices: new Error('沒有這個指令') })
  await broken.ui.refreshLogin()
  assert.deepEqual([broken.ui.state.loginFailed, broken.ui.state.loginStuck], [true, false])
  const phone = machine({ failed: true, notices: stuck, local: false })
  await phone.ui.refreshLogin()
  assert.deepEqual([phone.st.asked, selfLoginLost(phone.ui.state)], [[], false])
})

test('#7526：打開設備與帳號那一刻重讀，開著時每隔一段時間再讀，本機登入好了會通知帳號那邊', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /watch\(devicesOpen, on => \{ if \(on\) void accounts\.refreshLogin\(\) \}\)/)
  assert.match(src, /setInterval\(\(\) => \{ if \(devicesOpen\(\) && listSeen\(\)\) void accounts\.refreshLogin\(\) \}, NOTICE_POLL_MS\)/)
  assert.match(src, /void accounts\.loadReports\(\[node\]\) \} else accounts\.loginRenewed\(\) \}/)
  assert.match(src, /a\.current === true && selfLoginLost\(accounts\.state\) \? \{ \.\.\.a, login_failed: true \}/)
})
