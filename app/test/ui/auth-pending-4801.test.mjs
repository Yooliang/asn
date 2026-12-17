import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AUTH_PENDING_MS, AUTH_PENDING_TEXT, createAuthPending } from '../../ui/lib/account/auth-pending.mjs'
import { authEntryOf } from '../../ui/lib/account/auth-entry.mjs'
import { accountDeviceRows, accountLoginLost } from '../../ui/lib/account/account-roster.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { AsnDeviceAuth } from '../../ui/parts/device-auth.mjs'
import { mountComponent } from '../helpers/render.mjs'

const acc = (email, failed) => ({ vendor: 'claude', email, current: email === 'a@x.test', ...(failed ? { login_failed: true } : {}) })
const rep = (at, ...accounts) => ({ error: '', asnOnline: true, reportedAt: at, accounts })
const rig = first => {
  const box = { report: first, clock: 1000, reloads: 0, ticking: false }
  const p = createAuthPending({
    read: () => box.report, reload: async () => { box.reloads++ }, now: () => box.clock,
    setIntervalFn: () => { box.ticking = true; return 1 }, clearIntervalFn: () => { box.ticking = false },
  })
  const phase = () => p.state.byNode.W?.phase ?? 'ok'
  const see = async report => { box.report = report; await p.tick() }
  return { p, box, phase, see }
}
const FAILED = rep('t0', acc('a@x.test', true), acc('b@x.test', false))

test('#4801 授權完成後先是確認中：旁邊本來就正常的帳號不算確認，原帳號變正常才算', async () => {
  const { p, box, phase, see } = rig(FAILED)
  p.start('W', 'a@x.test')
  assert.equal(phase(), 'pending')
  assert.ok(box.ticking)
  await see(FAILED)
  assert.equal(phase(), 'pending', '同一份回報不算新回報')
  await see(rep('t1', acc('a@x.test', true), acc('b@x.test', false)))
  assert.equal(phase(), 'pending', '只有一份新回報說失效：可能是授權前送出的')
  await see(rep('t2', acc('a@x.test', false), acc('b@x.test', false)))
  assert.equal(phase(), 'ok')
  assert.ok(!box.ticking, '沒有在等的就停掉計時')
  assert.equal(box.reloads, 3)
})

test('#4801 換了另一個帳號：出現基準裡沒有、現在正常的帳號就算確認到', async () => {
  const { p, phase, see } = rig(FAILED)
  p.start('W', 'a@x.test')
  await see(rep('t1', acc('a@x.test', true), acc('b@x.test', false), acc('c@x.test', false)))
  assert.equal(phase(), 'ok')
})

test('#4801 連兩份新回報都說失效：結束確認中，寫仍未授權', async () => {
  const { p, box, phase, see } = rig(FAILED)
  p.start('W', 'a@x.test')
  await see(rep('t1', acc('a@x.test', true)))
  await see(rep('t2', acc('a@x.test', true)))
  assert.equal(phase(), 'failed')
  assert.equal(p.mark({ W: box.report }).W.accounts[0].auth_state.text, AUTH_PENDING_TEXT.failed)
  assert.ok(!box.ticking)
})

test('#4801 逾時或失敗以後那台才回報正常：提示不再標上，也從狀態裡清掉', async () => {
  for (const ending of ['timeout', 'failed']) {
    const { p, box, phase, see } = rig(FAILED)
    p.start('W', 'a@x.test')
    if (ending === 'timeout') { box.clock += AUTH_PENDING_MS; await see(FAILED) } else { await see(rep('t1', acc('a@x.test', true))); await see(rep('t2', acc('a@x.test', true))) }
    assert.equal(phase(), ending)
    const later = rep('t9', acc('a@x.test', false), acc('b@x.test', false))
    assert.equal(p.mark({ W: later }).W.authState, undefined, `${ending}：新回報正常，不能還標著`)
    box.report = later
    p.settle()
    assert.equal(phase(), 'ok', `${ending}：狀態清掉`)
    assert.equal(p.mark({ W: FAILED }).W.authState, undefined)
  }
})

test('#4801 回報一直沒到：三分鐘後改回實際狀態並說可以再試', async () => {
  const { p, box, phase, see } = rig(FAILED)
  p.start('W', 'a@x.test')
  box.clock += AUTH_PENDING_MS - 1
  await see(FAILED)
  assert.equal(phase(), 'pending')
  box.clock += 1
  await see({ error: '讀不到', asnOnline: false, reportedAt: '', accounts: [] })
  assert.equal(phase(), 'timeout')
})

const devOf = accounts => ({ key: 'W', label: '家用機', self: false, online: true, asnOnline: true, caps: { login_phone: 1 }, kind: '電腦', vendors: [{ key: 'claude', label: 'Claude', state: 'logged_in', accounts, relogin: { kind: 'remote' } }] })
const marked = (p, report) => p.mark({ W: report }).W
const treeAccounts = report => report.accounts.map(a => ({ email: a.email, current: a.current === true, ...(a.login_failed ? { loginFailed: true } : {}), ...(a.auth_state ? { authState: a.auth_state } : {}) }))
const treeDev = report => ({ ...devOf(treeAccounts(report)), ...(report.authState ? { authState: report.authState } : {}) })

test('#4801 帳號頁：確認中不再寫登入已失效，狀態行寫授權確認中、重新登入鈕不能按；逾時回到失效加一句', async () => {
  const { p, box, see } = rig(FAILED)
  p.start('W', 'a@x.test')
  const rowsOf = () => accountDeviceRows([treeDev(marked(p, box.report))], 'claude', 'a@x.test', [])
  const card = rows => mountComponent(AsnAccountCard, { vendor: { key: 'claude', label: 'Claude' }, acct: { account: 'a@x.test', email: 'a@x.test', usedOn: [] }, rows })
  let rows = rowsOf()
  assert.equal(accountLoginLost(rows), false, '確認中卡片與名單上方不再寫登入已失效')
  let m = card(rows)
  try {
    assert.equal(m.find('p.asn-status.k-busy').textContent.trim(), AUTH_PENDING_TEXT.pending)
    assert.equal(m.find('.dv-relogin-btn').disabled, true)
  } finally { m.unmount() }
  box.clock += AUTH_PENDING_MS
  await see(FAILED)
  rows = rowsOf()
  assert.equal(accountLoginLost(rows), true)
  m = card(rows)
  try {
    assert.equal(m.find('p.asn-status.k-empty').textContent.trim(), AUTH_PENDING_TEXT.timeout)
    assert.equal(m.find('.dv-relogin-btn').disabled, false)
  } finally { m.unmount() }
})

test('#4801 授權分頁：同一份狀態，確認中不掛失效標籤、鈕變灰並說原因', () => {
  const { p } = rig(FAILED)
  p.start('W', 'a@x.test')
  const dev = treeDev(marked(p, FAILED))
  const m = mountComponent(AsnDeviceAuth, { dev })
  try {
    assert.equal(m.find('p.asn-status.k-busy').textContent.trim(), AUTH_PENDING_TEXT.pending)
    assert.equal(m.container.querySelectorAll('[data-email="a@x.test"] .asn-acct-lost').length, 0)
  } finally { m.unmount() }
  const entry = authEntryOf(dev, { account: dev.vendors[0].accounts[0] })
  assert.deepEqual([entry.enabled, entry.reason], [false, AUTH_PENDING_TEXT.pending])
})

test('#4801 接線：兩條授權流程成功才進確認中，設備樹讀的是標過的回報', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.js'), /if \(!healthy\) authPending\.start\(node, account\)/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /if \(!ok\) return;[^\n]*authPending\.start\(node\); reloginFlow\.close\(\)/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /watch\(\(\) => accounts\.state\.reports, \(\) => authPending\.settle\(\), \{ deep: true \}\)/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /reports: authPending\.mark\(accounts\.state\.reports\)/)
  assert.match(read('lib/device/device-tree.mjs'), /authState: a\.auth_state/)
})
