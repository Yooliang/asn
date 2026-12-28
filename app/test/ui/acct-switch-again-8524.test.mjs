import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { acctRowRun } from '../../ui/lib/mobile/mobile-acct.mjs'
import { createSamePress } from '../../ui/lib/core/client-id.mjs'
import { PHONE_ACCOUNT_CMDS, makeAccountsApi, makeMobileAccountApi } from '../../ui/lib/core/tauri.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DOWN = new Error('acct_switch 連線失敗：Failed to fetch')
const SHELLS = {
  電腦: invoke => ({ api: makeAccountsApi(invoke), vendor: 'grok' }),
  手機: invoke => ({ api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), remoteRun: acctRowRun(makeMobileAccountApi(invoke)), vendor: 'claude' }),
}

function rig(kind, answers) {
  const sent = []
  const invoke = async (cmd, args) => {
    if (cmd.endsWith('_status')) return { switches: args.ids.map(id => ({ id, status: 'ok' })) }
    if (!['acct_remote_request', 'android_acct_switch'].includes(cmd)) return {}
    sent.push(args)
    const a = answers.shift() ?? { id: `s${sent.length}` }
    if (a instanceof Error) throw a
    return a
  }
  const { api, remoteRun, vendor } = SHELLS[kind](invoke)
  const ui = createAccountsUi({ invoke, api, ...(remoteRun ? { remoteRun } : {}), reactive: x => x, sleep: async () => {}, pollMs: 1, log: () => {} })
  const press = async (email, node = kind) => (await ui.switchRow({ vendor, email, node, label: '工作機', synced: () => true })).phase
  return { press, sent }
}

for (const kind of Object.keys(SHELLS)) {
  test(`#8524 ${kind}：送出時斷線，照樣再按帶同一個編號；收到了再按、換別的帳號就是新的`, async () => {
    const r = rig(kind, [DOWN, DOWN])
    const phases = []
    for (const email of ['a@x.test', 'a@x.test', 'a@x.test', 'a@x.test', 'b@x.test']) phases.push(await r.press(email))
    assert.deepEqual(phases, ['fail', 'fail', 'ok', 'ok', 'ok'])
    const [one, two, three, next, other] = r.sent.map(a => a.clientId)
    assert.match(one, UUID)
    assert.deepEqual([two, three], [one, one])
    assert.equal(new Set([one, next, other]).size, 3)
  })

  test(`#8524 ${kind}：同一台換別的帳號成功過，之前斷掉的那次就不再接回；別台不受影響`, async () => {
    const r = rig(kind, [DOWN, DOWN])
    for (const [email, node] of [['a@x.test', 'n1'], ['a@x.test', 'n2'], ['b@x.test', 'n1'], ['a@x.test', 'n1'], ['a@x.test', 'n2']]) await r.press(email, `${kind}${node}`)
    const [one, two, , one2, two2] = r.sent.map(a => a.clientId)
    assert.notEqual(one2, one)
    assert.equal(two2, two)
  })
}

test('#8524 沒收到回應的編號只留十分鐘，九分鐘內再按還是同一次', async () => {
  let clock = 0, n = 0
  const press = createSamePress({ newId: () => `id${++n}`, now: () => clock })
  const seen = []
  for (const wait of [0, 9, 9, 11]) {
    clock += wait * 60_000
    await press('那台', { email: 'a@x.test' }, async b => { seen.push(b.client_id) })
  }
  assert.deepEqual(seen, ['id1', 'id1', 'id1', 'id2'])
})
