import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTH_PENDING_MS, AUTH_PENDING_TEXT, createAuthPending } from '../../ui/lib/account/auth-pending.mjs'
import { accountDeviceRows, accountLoginLost } from '../../ui/lib/account/account-roster.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { mountComponent } from '../helpers/render.mjs'

const OLD = { vendor: 'claude', email: 'old@x.test', current: true }
const NEW = 'New@x.test'
const rep = at => ({ error: '', asnOnline: true, reportedAt: at, accounts: [OLD] })
const rig = () => {
  const box = { report: rep('t0'), clock: 1000 }
  const p = createAuthPending({
    read: () => box.report, reload: async () => {}, now: () => box.clock,
    setIntervalFn: () => 1, clearIntervalFn: () => {},
  })
  return { p, box }
}
const treeDev = report => ({
  key: 'W', label: '家用機', self: false, online: true, asnOnline: true, kind: '電腦',
  ...(report.authState ? { authState: report.authState } : {}),
  vendors: [{ key: 'claude', label: 'Claude', state: 'logged_in', relogin: { kind: 'remote' }, accounts: report.accounts.map(a => ({ email: a.email, current: a.current === true })) }],
})
const rowsFor = (p, box, email) => accountDeviceRows([treeDev(p.mark({ W: box.report }).W)], 'claude', email, [])

test('#4137 新帳號還沒進那台回報：帳號卡有確認中列，別張卡沒有，不寫登入已失效', () => {
  const { p, box } = rig()
  p.start('W', NEW)
  const rows = rowsFor(p, box, 'new@x.test')
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].node, rows[0].label, rows[0].current, rows[0].state], ['W', '家用機', false, 'relogin'])
  assert.equal(rows[0].authState.text, AUTH_PENDING_TEXT.pending)
  assert.equal(accountLoginLost(rows), false)
  assert.deepEqual(rowsFor(p, box, 'old@x.test').map(r => r.authState), [undefined], '舊帳號卡不掛確認中')
  assert.deepEqual(rowsFor(p, box, 'other@x.test'), [], '沒關係的帳號卡沒有這一列')
  const m = mountComponent(AsnAccountCard, { vendor: { key: 'claude', label: 'Claude' }, acct: { account: 'new@x.test', email: 'new@x.test', usedOn: [] }, rows })
  try {
    assert.equal(m.find('p.asn-status.k-busy').textContent.trim(), AUTH_PENDING_TEXT.pending)
    assert.equal(m.find('.dv-relogin-btn').disabled, true)
  } finally { m.unmount() }
})

test('#4137 逾時後同一列留著寫原因、重新登入鈕能按；回報到了就回到既有列不重複', async () => {
  const { p, box } = rig()
  p.start('W', NEW)
  box.clock += AUTH_PENDING_MS
  await p.tick()
  let rows = rowsFor(p, box, 'new@x.test')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].authState.text, AUTH_PENDING_TEXT.timeout)
  const m = mountComponent(AsnAccountCard, { vendor: { key: 'claude', label: 'Claude' }, acct: { account: 'new@x.test', email: 'new@x.test', usedOn: [] }, rows })
  try {
    assert.equal(m.find('p.asn-status.k-empty').textContent.trim(), AUTH_PENDING_TEXT.timeout)
    assert.equal(m.find('.dv-relogin-btn').disabled, false)
  } finally { m.unmount() }
  box.report = { error: '', asnOnline: true, reportedAt: 't9', accounts: [OLD, { vendor: 'claude', email: 'new@x.test', current: false }] }
  p.settle()
  rows = rowsFor(p, box, 'new@x.test')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].authState, undefined)
})

test('#4137 沒指名帳號的確認中不補列', () => {
  const { p, box } = rig()
  p.start('W')
  assert.deepEqual(rowsFor(p, box, 'new@x.test'), [])
})
