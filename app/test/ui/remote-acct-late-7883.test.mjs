import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const reply = (...emails) => ({ accounts: emails.map((email, i) => ({ email, vendor: 'claude', current: i === 0 })), asn_online: true })

function setup() {
  const lists = [], ticks = [], sent = [], status = {}
  const invoke = (cmd, args) => {
    if (cmd === 'acct_remote_list') return new Promise((ok, no) => lists.push({ args: JSON.stringify(args), ok, no }))
    if (cmd === 'acct_remote_request') { sent.push(JSON.stringify(args)); return Promise.resolve({ id: `S${sent.length}` }) }
    if (cmd === 'acct_remote_status') return Promise.resolve({ switches: Object.entries(status).map(([id, st]) => ({ id, status: st })) })
    return Promise.resolve(null)
  }
  const ui = createAccountsUi({ invoke, reactive: o => o, log: () => {}, sleep: () => new Promise(r => ticks.push(r)) })
  const answer = async (node, v) => { const i = lists.findIndex(x => x.args.includes(node)); assert.ok(i >= 0, node); const [x] = lists.splice(i, 1); if (v instanceof Error) x.no(v); else x.ok(v); await settle() }
  const tick = async () => { for (const t of ticks.splice(0)) t(); await settle() }
  return { ui, r: ui.state.remote, answer, tick, sent, status, emails: () => ui.state.remote.list.map(a => a.email) }
}
async function opened(t, node, ...emails) { void t.ui.remoteSelect(node); await t.answer(node, reply(...emails)) }

test('#7883 甲的帳號清單晚回來（成功或失敗）：不列在乙的視窗，回報記在甲', async () => {
  const t = setup()
  void t.ui.remoteSelect('NODE-A')
  void t.ui.remoteSelect('NODE-B')
  await t.answer('NODE-A', reply('a1@example.test'))
  assert.deepEqual([t.emails(), t.r.loading, t.ui.state.reports['NODE-B']], [[], true, undefined])
  assert.match(JSON.stringify(t.ui.state.reports['NODE-A']), /a1@example\.test/)
  await t.answer('NODE-B', reply('b1@example.test'))
  assert.deepEqual([t.emails(), t.r.loading], [['b1@example.test'], false])
  void t.ui.remoteSelect('NODE-A')
  assert.deepEqual(t.emails(), [], '還在讀的時候不留上一台的清單')
  void t.ui.remoteSelect('NODE-B')
  await t.answer('NODE-B', reply('b1@example.test'))
  await t.answer('NODE-A', new Error('offline'))
  assert.deepEqual([t.emails(), t.r.msg], [['b1@example.test'], ''])
})

test('#7883 等甲的結果時打開乙：乙沒有甲的訊息、可以切換；回到甲看得到等到哪裡、不能重複送', async () => {
  const t = setup()
  await opened(t, 'NODE-A', 'a1@example.test', 'a2@example.test')
  void t.ui.remoteSwitch('a2@example.test'); await settle()
  const waiting = t.r.msg
  assert.ok(waiting && t.r.busy)
  await opened(t, 'NODE-B', 'b1@example.test', 'b2@example.test')
  assert.deepEqual([t.r.msg, t.r.busy], ['', false])
  await opened(t, 'NODE-A', 'a1@example.test', 'a2@example.test')
  assert.deepEqual([t.r.msg, t.r.busy], [waiting, true])
  void t.ui.remoteSwitch('a2@example.test'); await settle()
  assert.equal(t.sent.length, 1)
  await opened(t, 'NODE-B', 'b1@example.test', 'b2@example.test')
  t.status.S1 = 'ok'
  await t.tick()
  assert.deepEqual([t.r.msg, t.r.busy, t.emails()], ['', false, ['b1@example.test', 'b2@example.test']])
  await t.answer('NODE-A', reply('a2@example.test', 'a1@example.test'))
  assert.match(JSON.stringify(t.ui.state.reports['NODE-A']), /a2@example\.test.*a1@example\.test/)
  assert.deepEqual(t.emails(), ['b1@example.test', 'b2@example.test'])
  void t.ui.remoteSwitch('b2@example.test'); await settle()
  assert.match(t.sent[1], /NODE-B/)
})

test('#7883 視窗一直開著：結果和重讀照舊，關掉後不留讀取中', async () => {
  const t = setup()
  await opened(t, 'NODE-A', 'a1@example.test', 'a2@example.test')
  void t.ui.remoteSwitch('a2@example.test'); await settle()
  t.status.S1 = 'ok'
  await t.tick()
  await t.answer('NODE-A', reply('a2@example.test', 'a1@example.test'))
  assert.deepEqual([t.emails()[0], t.r.busy], ['a2@example.test', false])
  assert.match(t.r.msg, /a2@example\.test/)
  void t.ui.remoteSelect('NODE-A')
  await t.ui.remoteSelect('')
  await t.answer('NODE-A', reply('a1@example.test'))
  assert.deepEqual([t.emails(), t.r.loading], [[], false])
})

test('#8264 換看另一台時，還在讀或讀不到，都不留上一台的回報時間和在線', async () => {
  const t = setup()
  void t.ui.remoteSelect('NODE-A')
  await t.answer('NODE-A', { ...reply('a1@example.test'), reported_at: '2026-12-26T01:00:00Z' })
  assert.deepEqual([t.r.reportedAt, t.r.asnOnline], ['2026-12-26T01:00:00Z', true])
  void t.ui.remoteSelect('NODE-A')
  assert.deepEqual([t.r.reportedAt, t.r.asnOnline], ['2026-12-26T01:00:00Z', true])
  await t.answer('NODE-A', { ...reply('a1@example.test'), reported_at: '2026-12-26T01:00:00Z' })
  void t.ui.remoteSelect('NODE-B')
  assert.deepEqual([t.r.reportedAt, t.r.asnOnline], ['', false])
  await t.answer('NODE-B', new Error('offline'))
  assert.deepEqual([t.r.reportedAt, t.r.asnOnline], ['', false])
})
