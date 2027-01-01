import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { SETTING_READ_MS } from '../../ui/lib/settings/setting-reread.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { settingMe, storeWithMe } from '../smoke/smoke-me.mjs'

const VIEW = '允許移動設備查看終端', NOTE = '還沒從帳號讀到安全性設定，這幾項先照這台原本的設定。'
const base = tableFor({ state: { signedIn: true } })
const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table: {
  store_load: storeWithMe(base, settingMe('look')),
  bridge_status: { enabled: true, running: true, remote_launch: true, mobile_view: true, perm_phone: true, error: null }, launch_prefs_get: { claudeRemoteControl: true }, acct_remote_allow_get: true,
} })
const { doc, win } = page
const back = { account: { keep_photo_location: true, remote_launch: true, mobile_view: true, perm_phone: true, remote_control: true, allow_switch: true }, here: null, note: '', down: false, hold: {}, wait: {}, sets: [], reads: 0 }
back.here = { ...back.account }
const bridge = () => ({ enabled: true, running: true, remote_launch: back.here.remote_launch, mobile_view: back.here.mobile_view, perm_phone: back.here.perm_phone, error: null })
const answers = {
  bridge_status: () => { back.reads++; return bridge() },
  launch_prefs_get: () => ({ cwdAllow: ['C:\\work'], recentCwd: [], claudeRemoteControl: back.here.remote_control, accountSecurityPending: back.note || null }),
  acct_remote_allow_get: () => back.here.allow_switch,
  auth_account_security_get: () => { if (back.down) throw new Error('連不上，請檢查網路'); back.here = { ...back.account }; return { ...back.here } },
  auth_account_security_set: ({ key, on }) => {
    back.sets.push([key, on])
    if (back.down) throw new Error('連不上，請檢查網路')
    back.account[key] = on
    back.here = { ...back.account }
    return { ...back.here }
  },
}
globalThis.__smokeAround.push(async (cmd, args, next) => {
  if (!answers[cmd]) return next(cmd, args)
  await back.wait[cmd]
  const value = await answers[cmd](args)
  await back.hold[cmd]
  return value
})
const waits = [], later = globalThis.setTimeout, cancel = globalThis.clearTimeout
globalThis.setTimeout = (f, ms, ...a) => { if (ms !== SETTING_READ_MS) return later(f, ms, ...a); const w = { f, on: true }; waits.push(w); return w }
globalThis.clearTimeout = id => { if (waits.includes(id)) id.on = false; else cancel(id) }
after(() => { globalThis.setTimeout = later; globalThis.clearTimeout = cancel })
const due = () => waits.filter(w => w.on)
const quarter = async () => { for (const w of due()) { w.on = false; w.f() } await settle() }
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => later(r)) }
const row = label => [...doc.querySelectorAll('.asn-row')].find(r => r.querySelector('.asn-row-label')?.textContent === label)
const on = name => row(name)?.querySelector('.asn-toggle').getAttribute('aria-checked')
const press = name => row(name).querySelector('.asn-toggle').dispatchEvent(new win.Event('click', { bubbles: true }))
const why = name => row(name).querySelector('.asn-status.k-fail')?.textContent ?? ''
const { ui } = await import('../../ui/pages/list/core-roster.mjs')
const go = async (cat, name) => { ui.panel.setting = cat; await waitFor(() => (name ? row(name) : !row(VIEW)), { timeout: 8000, what: cat }); await settle() }
const fivePlus = () => ['允許我的其他設備替你的電腦開新夥伴', VIEW, SECURITY_TEXT.permPhone, SECURITY_TEXT.remoteControl, SECURITY_TEXT.allowSwitch].map(on)
const remote = change => Object.assign(back.account, change)

test('#8488 電腦安全性頁：進來就是手機剛改的值；開著時也跟著變；離開後不再讀', async () => {
  await go('look')
  remote({ mobile_view: false, remote_control: false, allow_switch: false })
  await go('security', VIEW)
  assert.deepEqual(fivePlus(), ['true', 'false', 'true', 'false', 'false'])
  assert.equal(due().length, 1)
  back.here = { ...back.here, remote_launch: false, mobile_view: true, perm_phone: false, remote_control: true, allow_switch: true }
  Object.assign(back.account, back.here)
  await quarter()
  assert.deepEqual(fivePlus(), ['false', 'true', 'false', 'true', 'true'])
  await go('look')
  const reads = back.reads
  assert.equal(due().length, 0)
  await quarter()
  assert.equal(back.reads, reads)
})

test('#8488 Claude 進階頁也一樣：進來和開著時都跟著變', async () => {
  remote({ perm_phone: true, remote_control: false })
  await go('advanced:claude', SECURITY_TEXT.permPhone)
  assert.deepEqual([on(SECURITY_TEXT.permPhone), on(SECURITY_TEXT.remoteControl)], ['true', 'false'])
  back.here = { ...back.here, perm_phone: false, remote_control: true }
  Object.assign(back.account, back.here)
  await quarter()
  assert.deepEqual([on(SECURITY_TEXT.permPhone), on(SECURITY_TEXT.remoteControl)], ['false', 'true'])
})

test('#8488 斷線時按開關：開關不動，那一列下面寫原因，重讀也不會消失；存成功就收掉', async () => {
  await go('look')
  remote({ remote_launch: true, mobile_view: true, perm_phone: true, remote_control: true, allow_switch: true })
  await go('security', VIEW)
  back.down = true
  for (const name of ['允許我的其他設備替你的電腦開新夥伴', VIEW, SECURITY_TEXT.permPhone, SECURITY_TEXT.remoteControl, SECURITY_TEXT.allowSwitch]) {
    press(name)
    await settle()
    assert.match(why(name), /連不上/, name)
    assert.equal(on(name), 'true', name)
    await quarter()
    assert.match(why(name), /連不上/, `重讀之後：${name}`)
  }
  back.down = false
  press(VIEW)
  await settle()
  assert.deepEqual([on(VIEW), why(VIEW)], ['false', ''])
  press(SECURITY_TEXT.remoteControl)
  await settle()
  assert.deepEqual([on(SECURITY_TEXT.remoteControl), why(SECURITY_TEXT.remoteControl)], ['false', ''])
})

test('#8488 失敗的原因離開那一頁就收掉，回來不會還掛著', async () => {
  back.down = true
  press(VIEW)
  await settle()
  assert.match(why(VIEW), /連不上/)
  back.down = false
  await go('look')
  await go('security', VIEW)
  assert.equal(why(VIEW), '')
})

test('#8488 正在切的時候讀回來的舊值不會把開關彈回去', async () => {
  for (const [name, cmd] of [[VIEW, 'bridge_status'], [SECURITY_TEXT.remoteControl, 'launch_prefs_get'], [SECURITY_TEXT.allowSwitch, 'acct_remote_allow_get']]) {
    const was = on(name)
    let open
    back.hold[cmd] = new Promise(r => { open = r })
    await quarter()
    back.hold[cmd] = null
    press(name)
    await settle()
    const now = on(name)
    assert.notEqual(now, was, name)
    open()
    await settle()
    assert.equal(on(name), now, name)
  }
})

test('#8488 還在存的時候輪到重讀：不讀，存好之後開關停在剛按的那一邊', async () => {
  const name = SECURITY_TEXT.remoteControl, was = on(name)
  let saved, read
  back.wait.auth_account_security_set = new Promise(r => { saved = r })
  back.hold.launch_prefs_get = new Promise(r => { read = r })
  press(name)
  await quarter()
  saved()
  await settle()
  assert.notEqual(on(name), was)
  read()
  await settle()
  assert.notEqual(on(name), was)
  back.wait = {}
  back.hold = {}
})

test('#8488 還沒從帳號讀到設定時，安全性頁和 Claude 進階頁都寫出那句說明；讀到就收掉', async () => {
  back.note = NOTE
  await quarter()
  assert.ok(row(SECURITY_TEXT.remoteControl).textContent.includes(NOTE))
  await go('advanced:claude', SECURITY_TEXT.remoteControl)
  assert.ok(row(SECURITY_TEXT.remoteControl).textContent.includes(NOTE))
  back.note = ''
  await quarter()
  assert.ok(!row(SECURITY_TEXT.remoteControl).textContent.includes(NOTE))
})
