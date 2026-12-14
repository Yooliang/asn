import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { useNarrowAsks } from '../../ui/pages/list/use-narrow-asks.mjs'
import { makeDeskPeerVerify } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { makeDesktopAccountAuthApi } from '../../ui/lib/core/tauri.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
after(() => probe.unmount())
const settle = async (n = 6) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await V.nextTick() } }

function rig({ enabled, drawerEnabled, narrowLayout = true, busy = false, accountAuth = null }) {
  const asked = []
  const timers = []
  const pushed = []
  const nav = V.reactive({ sheet: '' })
  const narrow = V.reactive(useNarrowAsks({
    reactive: V.reactive, enabled: () => enabled, drawerEnabled: () => drawerEnabled,
    askApi: { secretPending: async () => { asked.push('secretPending'); return { requests: [] } }, secretReply: async () => {}, termReqList: async () => { asked.push('termReqList'); return { requests: [] } }, termReqDecide: async () => {} },
    accountAuth: accountAuth ?? { nodeState:async node => { asked.push(`nodeState ${node}`); return { trusted: true, paired: true } }, deviceRequest: async node => { asked.push(`deviceRequest ${node}`); return {} }, deviceFetch: async () => ({}), deviceCancel: async () => ({}), secretPending: async () => ({ requests: [] }), secretReply: async () => ({}) },
    verifyApi: {}, openLink: async () => {}, notify: () => {}, readClipboard: async () => '', signedIn: () => true, visible: () => true, deviceName: () => '工作機', bellTaps: [], onAuthorized() {},
    sheetNav: { nav, push: record => { if (!narrowLayout || busy) return false; pushed.push(record); nav.sheet = record; return true }, gate: { busy: () => busy } },
    setIntervalFn: (fn, ms) => { timers.push([fn, ms]); return timers.length },
  }))
  return { narrow, asked, timers, pushed }
}

test('#3166 電腦版：授權抽屜打得開並向那台發起；不替電腦版定時查一般的密碼與終端請求', async () => {
  const r = rig({ enabled: false, drawerEnabled: true })
  r.narrow.openRelogin({ node: 'DGX', label: 'DGX', account: '', route: 'device' })
  await settle()
  assert.deepEqual(r.pushed, ['relogin'])
  assert.equal(r.narrow.reloginDrawer.state.active, true)
  assert.ok(r.asked.includes('nodeState DGX') && r.asked.includes('deviceRequest DGX'), r.asked.join('、'))
  for (const [fn] of [...r.timers]) fn()
  await settle()
  assert.ok(!r.asked.includes('secretPending') && !r.asked.includes('termReqList'), r.asked.join('、'))
  r.narrow.reloginDrawer.stop()
})

test('#3166 電腦版真傳輸：授權頁就緒後一直查得到那台的進度，不會自己判失敗', async () => {
  const calls = []
  const replies = {
    setup_node_state: { trusted: true, paired: true }, setup_device_request: { rid: 'R'.repeat(22) },
    setup_device_fetch: { state: 'ready', url: 'https://claude.ai/oauth/authorize?code_challenge=abc', code: '0123456789ab' },
    secret_req_pending: { requests: [] }, setup_remote_status: { nodes: [] },
  }
  const r = rig({ enabled: false, drawerEnabled: true, accountAuth: makeDesktopAccountAuthApi(async cmd => { calls.push(cmd); return replies[cmd] ?? {} }) })
  r.narrow.openRelogin({ node: 'DGX', label: 'DGX', account: '', route: 'device' })
  for (let i = 0; i < 8; i++) { await settle(); for (const [fn] of [...r.timers]) fn() }
  await settle()
  assert.notEqual(r.narrow.reloginDrawer.state.step, 'fail', r.narrow.reloginDrawer.state.reason)
  assert.ok(calls.filter(c => c === 'setup_remote_status').length >= 4, calls.join('、'))
  r.narrow.reloginDrawer.stop()
})

test('#3166 電腦寬版：沒有返回紀錄可佔，抽屜照樣打開；導覽正忙時不開', async () => {
  const wide = rig({ enabled: false, drawerEnabled: true, narrowLayout: false })
  wide.narrow.openRelogin({ node: 'DGX', route: 'device' })
  await settle()
  assert.deepEqual([wide.narrow.reloginDrawer.state.active, wide.pushed], [true, []])
  wide.narrow.reloginDrawer.stop()
  const moving = rig({ enabled: false, drawerEnabled: true, busy: true })
  moving.narrow.openRelogin({ node: 'DGX', route: 'device' })
  await settle()
  assert.deepEqual([moving.narrow.reloginDrawer.state.active, moving.asked], [false, []])
})

test('#3166 網頁版（沒有授權傳輸）：抽屜不開', async () => {
  const r = rig({ enabled: false, drawerEnabled: false })
  r.narrow.openRelogin({ node: 'DGX', route: 'device' })
  await settle()
  assert.deepEqual([r.pushed, r.asked], [[], []])
})

test('#3166 電腦版核對指紋：出題與手機同一套整理，作答走電腦版指令、直接拿結果', async () => {
  const calls = []
  const options = ['1', '2', '3', '4'].map(d => Array(4).fill(d.repeat(4)).join(' '))
  let state = { state: 'ok', id: 'q1', options, name: '' }
  const verify = makeDeskPeerVerify(async (cmd, args) => { calls.push([cmd, args]); return cmd === 'device_known_challenge' ? state : 'done' })
  const q = await verify.challenge({ node: 'DGX' })
  assert.equal(q.state, 'ok')
  assert.equal(q.options.length, 4)
  assert.equal(await verify.pick('q1', 2), 'done')
  assert.equal(await verify.pick('q1', 9), 'expired')
  assert.deepEqual(calls, [['device_known_challenge', { node: 'DGX' }], ['device_known_answer', { id: 'q1', pick: 2 }]])
  state = { state: 'blocked' }
  assert.deepEqual(await verify.challenge({ node: 'DGX' }), { state: 'blocked' })
  assert.equal(await makeDeskPeerVerify(async () => 'cancel').pick('q1', 0), 'cancel')
  await assert.rejects(() => makeDeskPeerVerify(async () => 'right').pick('q1', 0), /unexpected/)
})
