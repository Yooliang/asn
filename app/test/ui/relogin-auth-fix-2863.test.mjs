import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { LOGIN_LOST_TEXT, accountDeviceRows, deviceLoginLost } from '../../ui/lib/account/account-roster.mjs'
import { authEntryOf } from '../../ui/lib/account/auth-entry.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { DRAWER_TEXT } from '../../ui/lib/account/relogin-drawer.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { URL_OK, SID, mark, row, rig, ready, toOpen } from '../helpers/relogin-rig.mjs'
import { FLOW_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { pickRequest } from '../../ui/lib/account/relogin-drawer.mjs'
import { loginUrlState, safeLoginUrl } from '../../ui/lib/mobile/mobile-device-login.mjs'

const ui = p => fs.readFileSync(new URL('../../ui/' + p, import.meta.url), 'utf8')
const NOW = Date.parse('2026-12-11T12:00:00Z')
const at = new Date(NOW).toISOString()
const friends = [
  { node: 'S', device: '本機', engine: 'claude', kind: 'pc' },
  { node: 'W', device: '工作機', engine: 'claude', kind: 'pc', status: 'online' },
]
const dev = (accounts, { caps = null } = {}) => buildDeviceTree({ friends, nodeOrder: ['S', 'W'], selfNode: 'S', reports: { W: { error: '', asnOnline: true, reportedAt: at, accounts } }, machines: { W: { caps } }, now: NOW }).find(d => d.key === 'W')
const CAPS = { login_phone: 1 }
const codex = [{ vendor: 'codex', email: 'c@x.test', plan: 'plus', current: true }]
const lost = [{ vendor: 'claude', email: 'a@x.test', plan: 'claude_pro', current: true, login_failed: true }]

test('沒登入過 Claude 的無畫面電腦：細部頁不寫「登入已失效」、不給黃色列，授權入口照給', () => {
  for (const accounts of [[], codex]) {
    const d = dev(accounts, { caps: CAPS })
    assert.equal(d.vendors.find(v => v.key === 'claude').relogin?.kind, 'remote')
    assert.equal(deviceLoginLost(d), null)
    assert.equal(deviceLoginLost(dev(accounts)), null)
    const entry = authEntryOf(d, { supported: true })
    assert.deepEqual([entry.show, entry.enabled, entry.label], [true, true, ENTRY_TEXT.newButton])
  }
})

test('真的登入失效：有能力與沒能力（舊路）都給「重新授權」鈕', () => {
  assert.deepEqual(deviceLoginLost(dev(lost, { caps: CAPS })), { relogin: true, reason: LOGIN_LOST_TEXT.row, account: 'a@x.test' })
  assert.deepEqual(deviceLoginLost(dev(lost)), { relogin: true, reason: LOGIN_LOST_TEXT.row, account: 'a@x.test' })
})

test('帳號頁的設備列：沒登入過 Claude 的那台不出現登入失效的列', () => {
  const tree = [dev(codex, { caps: CAPS })]
  assert.deepEqual(accountDeviceRows(tree, 'claude', 'a@x.test', []).filter(r => r.loginFailed), [])
})

test('手機上登入失效的鈕與黃色列都寫「重新授權」，電腦版維持原字', async () => {
  assert.equal(LOGIN_LOST_TEXT.authButton, ENTRY_TEXT.rowButton)
  const tree = [dev(lost, { caps: CAPS })]
  const rows = accountDeviceRows(tree, 'claude', 'a@x.test', [])
  const props = { vendor: 'claude', acct: { account: 'a@x.test', plan: 'claude_pro', quota: null }, rows, loginLost: true }
  const labelOf = async extra => {
    const m = mountComponent(AsnAccountCard, { ...props, ...extra })
    try { return m.findAll('.dv-relogin-btn').map(b => b.textContent.trim()) } finally { m.unmount() }
  }
  assert.deepEqual(await labelOf({ layout: 'stack', reloginLabel: LOGIN_LOST_TEXT.authButton }), [ENTRY_TEXT.rowButton])
  assert.deepEqual(await labelOf({}), [LOGIN_LOST_TEXT.button])
  const mhtml = ui('pages/m/m.html')
  assert.match(mhtml, /:relogin-label="LOGIN_LOST_TEXT\.authButton"/)
  assert.match(mhtml, /@click="acctReloginPress\([^"]*\)">\{\{ LOGIN_LOST_TEXT\.authButton \}\}/)
  assert.doesNotMatch(mhtml, /LOGIN_LOST_TEXT\.button/)
})

test('抽屜關掉後的提示指到真實的鈕名', () => {
  for (const text of [DRAWER_TEXT.notePartCode('家用'), DRAWER_TEXT.noteWrongCode('家用')]) {
    assert.ok(text.includes(`「${ENTRY_TEXT.newButton}」「${ENTRY_TEXT.anotherButton}」或「${ENTRY_TEXT.rowButton}」`), text)
    assert.ok(!text.includes('「授權」'), text)
  }
})

test('進度格：格數跟著步數走，樣式不寫死欄數（七步不會折成 4＋3）', () => {
  const css = ui('parts/relogin-drawer.css')
  const block = css.match(/\.m-rl-steps\{[^}]*\}/)?.[0] ?? ''
  assert.match(block, /grid-auto-flow:column/)
  assert.match(block, /grid-auto-columns:minmax\(0,1fr\)/)
  assert.doesNotMatch(block, /grid-template-columns/)
  for (const f of fs.readdirSync(new URL('../../ui/', import.meta.url), { recursive: true }).filter(f => f.endsWith('.css'))) {
    for (const m of ui(f).matchAll(/\.m-rl-steps[^{]*\{[^}]*\}/g)) assert.doesNotMatch(m[0], /repeat\(\d/, `${f} 把進度格欄數寫死`)
  }
})

test('外殼接線：兩個插槽各自要有自己的授權處理，不能靠另一行頂替', () => {
  const lines = src => src.split('\n')
  const mhtml = lines(ui('pages/m/m.html'))
  const nu = mhtml.filter(l => l.includes('#auth-new="{ dev }"'))
  const rw = mhtml.filter(l => l.includes('#auth-row="{ dev, account }"'))
  assert.equal(nu.length, 1)
  assert.equal(rw.length, 1)
  assert.match(nu[0], /kind="new" :dev="dev" :api="acctAuth\.api" @authorize="acctAuth\.authorize"><\/asn-auth-entry>/)
  assert.match(rw[0], /kind="row" :dev="dev" :account="account" :api="acctAuth\.api" @authorize="acctAuth\.authorize"><\/asn-auth-entry>/)
  const panel = lines(ui('lib/settings/settings-panel.mjs'))
  const pn = panel.filter(l => l.includes('#auth-new="{ dev }"'))
  const pr = panel.filter(l => l.includes('#auth-row="{ dev, account }"'))
  assert.equal(pn.length, 1)
  assert.equal(pr.length, 1)
  assert.match(pn[0], /kind="new" :dev="dev" :api="accountAuth"><\/asn-auth-entry>/)
  assert.match(pr[0], /kind="row" :dev="dev" :account="account" :api="accountAuth"><\/asn-auth-entry>/)
})

test('操作文件的配對說明寫了被標為已擋下時怎麼做', () => {
  const doc = fs.readFileSync(new URL('../../../docs/design/LINUX-HEADLESS.md', import.meta.url), 'utf8')
  assert.ok(doc.includes('那台被標為已擋下時，請到認得的電腦忘記它，再重新配對。'))
})

const want = (extra = {}) => ({ node: 'H', label: '工作機', used: new Set(), ...extra })
const list = raw => ({ requests: raw })

test('同一台、同一個編號有兩筆以上的授權要求：不挑任何一筆、不送任何回答，停在說明並請按重來', async () => {
  const r = rig()
  await r.flow.open('H', '工作機', '', { route: 'device' })
  r.w.fetchQ = [ready]
  r.w.status = { nodes: [{ id: 'H', setup: { state: 'taken', detail: '' } }] }
  await r.flow.poll()
  r.w.pending = [row('m1'), row('m2')]
  await r.flow.poll()
  assert.equal(r.s.step, 'fail')
  assert.equal(r.s.reason, FLOW_TEXT.several)
  assert.equal(r.s.req, null)
  assert.deepEqual(r.w.replies, [])
  assert.deepEqual(r.w.opened, [])
  assert.ok(FLOW_TEXT.several.includes('請按重來'))
  assert.equal(pickRequest(list([row('m1'), row('m2')]), want({ shortId: SID })), null)
  assert.equal(pickRequest(list([row('m1'), row('m2', { node_name: '別台' })]), want({ shortId: SID }))?.id, 'm1')
})

test('授權頁的網址要帶必備的參數：有帶才往下走，沒帶就不開、不進貼授權碼那一步，並請按重來', async () => {
  const stripped = URL_OK.replace(/&code_challenge=[^&]*/, '')
  const emptied = URL_OK.replace(/&code_challenge=[^&]*/, '&code_challenge=')
  assert.ok(URL_OK.includes('code_challenge=') && !stripped.includes('code_challenge='))
  for (const url of [stripped, emptied]) {
    const r = rig()
    await r.flow.open('H', '工作機', '', { route: 'device' })
    r.w.fetchQ = [{ ...ready, url }]
    r.w.status = { nodes: [{ id: 'H', setup: { state: 'taken', detail: '' } }] }
    await r.flow.poll()
    r.w.pending = [row('mine')]
    await r.flow.poll()
    assert.equal(r.s.step, 'fail')
    assert.equal(r.s.reason, FLOW_TEXT.urlIncomplete)
    assert.equal(r.s.req, null)
    assert.deepEqual(r.w.opened, [])
    assert.deepEqual(r.w.replies, [])
  }
  const ok = await toOpen()
  assert.equal(ok.s.step, 'open')
  assert.equal(ok.s.req.link, URL_OK)
})

test('網址檢查只有一個出口：device 流程用 mobile-device-login 的那一份', () => {
  assert.equal(loginUrlState(URL_OK, 'claude'), 'ok')
  assert.equal(loginUrlState(URL_OK.replace(/&code_challenge=[^&]*/, ''), 'claude'), 'incomplete')
  assert.equal(loginUrlState('https://evil.example/oauth/authorize?code_challenge=x', 'claude'), 'bad')
  assert.equal(safeLoginUrl(URL_OK.replace(/&code_challenge=[^&]*/, ''), 'claude'), '')
  assert.ok(!/code_challenge/.test(ui('lib/account/relogin-drawer.mjs')))
})
