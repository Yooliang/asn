import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { createReportAsk, ASK_AGAIN_MS, ASK_STEPS_MS } from '../../ui/lib/account/ask-report.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { makeAccountsApi, PHONE_ACCOUNT_CMDS } from '../../ui/lib/core/tauri.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { loggedOutFromCli, loggedOutFromStates, vendorStatesOf } from '../../ui/lib/launch/auto-run.mjs'
import { launchVendorCards } from '../../ui/lib/mobile/mobile-launch.mjs'

const page = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const from = page.indexOf('const loginAsk = createReportAsk(')
const block = page.slice(from, page.indexOf('}, { immediate: true })\n', page.indexOf('watch([deviceTree, cliStatus', from)) + 24)
const T0 = Date.parse('2026-12-24T01:00:00Z')
const OLD = '2026-12-24T00:58:00+00:00', NEW = '2026-12-24T01:00:01+00:00'
const IN = ['claude', 'codex', 'grok'].map(vendor => ({ vendor, email: `${vendor}@x.test`, plan: '', current: true }))
const list = (reported_at, out = []) => ({ node: 'PC', asn_online: true, reported_at, accounts: IN.filter(a => !out.includes(a.vendor)) })
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await Vue.nextTick() }

function mount({ cmds = {}, answer, reads = [], start = list(OLD) } = {}) {
  assert.ok(from > 0 && block.includes('dlgLoginOut.value'), '取得到清單頁那一段')
  const cmd = cmds.remoteList ?? 'acct_remote_list'
  let clock = T0
  const calls = [], waits = [], stops = []
  let last = start
  const invoke = async (command, args) => {
    if (command !== cmd) return null
    calls.push(args.ask ? `問 ${args.node}` : `讀 ${args.node}`)
    if (args.ask) return typeof answer === 'function' ? answer(args.node) : answer ?? null
    last = reads.shift() ?? last
    return last
  }
  const accounts = createAccountsUi({ invoke, api: makeAccountsApi(invoke, cmds), reactive: Vue.reactive, now: () => clock, log: () => {}, local: false })
  accounts.state.reports.PC = { error: '', asnOnline: true, reportedAt: start.reported_at, accounts: start.accounts, readAt: T0 }
  const launchers = { PC: { profiles: ['claude', 'codex', 'gemini', 'grok'].map(id => ({ id })) } }
  const friends = [{ id: 'PC~p', node: 'PC', agent: 'p', status: 'online', engine: 'claude' }]
  const deps = {
    ...Vue, info: { node: 'self' }, accounts, loggedOutFromCli, loggedOutFromStates, vendorStatesOf,
    createReportAsk: o => createReportAsk({ ...o, now: () => clock, sleep: ms => new Promise(done => waits.push([ms, done])) }),
    partnerDlg: Vue.reactive({ open: false, node: '' }), dlgLoginOut: Vue.ref({}), cliStatus: Vue.ref({}), acctReady: Vue.ref(true),
    deviceTree: Vue.computed(() => buildDeviceTree({ friends, selfNode: 'self', reports: accounts.state.reports, launchers, now: clock })),
    onBeforeUnmount: f => stops.push(f),
  }
  new Function(...Object.keys(deps), block)(...Object.values(deps))
  return {
    calls, waits, accounts, close: () => stops.forEach(f => f()), pass: ms => { clock += ms },
    async open(node = 'PC') { deps.partnerDlg.open = true; deps.partnerDlg.node = node; await settle() },
    async leave() { deps.partnerDlg.open = false; await settle() },
    async tick() { const [ms, done] = waits.shift(); clock += ms; done(); await settle() },
    marked: () => launchVendorCards({ profiles: launchers.PC.profiles }, { loggedOut: deps.dlgLoginOut.value }).filter(c => c.badge.kind === 'loggedOut').map(c => c.id).sort(),
  }
}

for (const [who, cmds] of [['電腦', {}], ['手機', PHONE_ACCOUNT_CMDS]]) {
  test(`#6956 ${who}：選到別台問一次，拿到「沒登入」才標，之後不再問`, async () => {
    const h = mount({ cmds, answer: { ...list(OLD), asked: true }, reads: [list(OLD), list(NEW, ['grok'])] })
    await h.open()
    assert.deepEqual([h.calls, h.marked()], [['問 PC'], []])
    await h.tick()
    assert.deepEqual(h.marked(), [], '還是舊的那份，不算回答')
    await h.tick()
    assert.deepEqual(h.marked(), ['grok'])
    assert.deepEqual([h.calls, h.waits.length <= 1], [['問 PC', '讀 PC', '讀 PC'], true])
    if (h.waits.length) await h.tick()
    assert.deepEqual([h.calls.length, h.waits], [3, []], '拿到回答就不再讀')
    await h.leave()
    await h.open()
    assert.deepEqual([h.calls.length, h.marked()], [3, ['grok']], '剛問過就不重問')
    h.pass(ASK_AGAIN_MS)
    await h.leave()
    await h.open()
    assert.equal(h.calls.at(-1), '問 PC', '過一陣子再選才再問')
  })
}

test('#6956 舊回報寫著沒登入、那台後來登入了：問到新的就不標', async () => {
  const h = mount({ start: list(OLD, ['claude', 'grok']), answer: { ...list(OLD, ['claude', 'grok']), asked: true }, reads: [list(NEW)] })
  assert.deepEqual(h.calls, [])
  await h.open()
  assert.deepEqual(h.marked(), [], '還沒回答，不拿舊的說沒登入')
  await h.tick()
  assert.deepEqual(h.marked(), [])
})

test('#6956 逾時不標，問完就停；晚到的回報一樣算數', async () => {
  const h = mount({ start: list(OLD, ['grok']), answer: { ...list(OLD, ['grok']), asked: true } })
  await h.open()
  for (const ms of ASK_STEPS_MS) { assert.equal(h.waits[0][0], ms); await h.tick() }
  assert.deepEqual([h.marked(), h.waits, h.calls.length], [[], [], 1 + ASK_STEPS_MS.length])
  h.accounts.state.reports.PC = { ...h.accounts.state.reports.PC, reportedAt: NEW }
  await settle()
  assert.deepEqual(h.marked(), ['grok'])
})

test('#6956 不在線、版本太舊、連線沒接上：後台說沒有問到，不標也不等', async () => {
  const h = mount({ start: list(OLD, ['grok']), answer: { ...list(OLD, ['grok']), asked: false } })
  await h.open()
  assert.deepEqual([h.marked(), h.waits, h.calls], [[], [], ['問 PC']])
})

test('#6956 旗標關著、後台還沒更新、或問的時候出錯：照現在的規則看手上那份回報，不多讀', async () => {
  for (const answer of [null, list(OLD, ['grok']), () => Promise.reject(new Error('acct_list HTTP 500'))]) {
    const h = mount({ start: list(OLD, ['grok']), answer })
    await h.open()
    assert.deepEqual([h.marked(), h.waits, h.calls], [['grok'], [], ['問 PC']])
  }
  const stale = mount({ start: list('2026-12-23T01:00:00+00:00', ['grok']), answer: null })
  await stale.open()
  assert.deepEqual(stale.marked(), [], '過期的本來就不標')
})

test('#6956 只問別台；關掉對話框、換一台、離開頁面就不再讀', async () => {
  const h = mount({ answer: { ...list(OLD), asked: true } })
  await h.open('self')
  assert.deepEqual(h.calls, [], '本機不用問')
  await h.open()
  await h.leave()
  await h.tick()
  assert.deepEqual([h.calls, h.waits], [['問 PC'], []])
  await h.open()
  await h.open('self')
  await h.tick()
  assert.deepEqual(h.calls, ['問 PC', '問 PC'])
  await h.open()
  h.close()
  await h.tick()
  assert.deepEqual([h.calls.length, h.waits], [3, []])
})
