import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { mineViewVia, piModelsOf, splitPane } from '../../ui/lib/chat/split-chat.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

function listWindow() {
  const ears = [], mine = { Q: true }
  const windowHub = () => createEventHub({ listen: async (n, fn) => { const e = [n, fn]; ears.push(e); return () => ears.splice(ears.indexOf(e), 1) } })
  const emit = (_evt, c) => { for (const [heard, fn] of [...ears]) if (heard === 'asn:mine-view') fn({ node: c.node, ok: mine[c.node] === true }) }
  return { windowHub, emit }
}

test('#7551 看別台終端：先問名單視窗是不是本人的設備，問不到當不知道', async () => {
  const w = listWindow()
  const api = mineViewVia({ api: { start: () => 1 }, hub: w.windowHub(), emit: w.emit, wait: 20 })
  assert.equal(await api.available('Q'), true)
  assert.equal(await api.available('X'), false)
  assert.equal(api.start(), 1)
  const [x, q] = await Promise.all([api.available('X'), api.available('Q')])
  assert.deepEqual([x, q], [false, true], '同時問兩台，各拿各的答案')
  assert.equal(await mineViewVia({ api: {}, hub: w.windowHub(), emit: () => {}, wait: 20 }).available('Q'), null)
  assert.equal(mineViewVia({ api: null, hub: w.windowHub(), emit: w.emit }), null)
})

test('#7551 分開的對話視窗接上看別台終端、打字、別台 pi 模型與換班接手；名單視窗照本人設備那一條回答', () => {
  const html = read('pages/chat/chat.html')
  for (const p of [':remote-view-api="remoteViewApi"', ':remote-input-api="remoteInputApi"', ':pi-models-for="piModelsFor"', ':handover="handover"', ':handover-busy="handoverBusy"']) assert.ok(html.includes(p), p)
  const open = read('pages/list/chat-open.mjs')
  assert.match(open, /c\.op === 'mine-view'\) emit\('asn:mine-view', \{ node: c\.node, ok: await mineViewApi\.available\(c\.node\)/)
  const rust = fs.readFileSync(new URL('../../src-tauri/src/lib/view_poller.rs', import.meta.url), 'utf8')
  assert.match(rust, /WindowEvent::Destroyed = ev \{ open\.set\(&viewing, view_remote::Want::Ended\); \}/, '對話視窗關掉就結束觀看')
})

test('#7551 別台 pi 的模型清單：名單視窗只送有清單的那幾台，對話視窗照設備拿', async () => {
  const piModels = piModelsOf({ Q: { pi_models: ['m1', 'm2'] }, R: { pi_models: [] }, S: {}, T: null })
  assert.deepEqual(piModels, { Q: ['m1', 'm2'] })
  const at = snap => splitPane({ id: 'Q/a', remoteView: null, snap: () => snap, bar: () => null, computed: f => f })
  assert.deepEqual(await at({ piModels }).piModelsFor('Q')(), ['m1', 'm2'])
  assert.equal(at({ piModels }).piModelsFor('S'), null)
  assert.equal(at(null).piModelsFor('Q'), null)
  assert.match(read('pages/list/launch-state.mjs'), /setPiModelsNow\(\(\) => piModelsOf\(remoteLaunchers\.value\)\)/)
  assert.match(read('pages/list/core-roster.mjs'), /emit\('asn:state', \{.*piModels: piModelsNow\(\)/)
})

test('#7551 對話視窗的看終端一定先問名單視窗，不直接用原本那條', async () => {
  const w = listWindow()
  const { remoteViewApi } = splitPane({ id: 'X/a', remoteView: { available: async () => true }, hub: w.windowHub(), emit: w.emit, snap: () => null, bar: () => null, computed: f => f })
  assert.equal(await remoteViewApi.available('X'), false, '名單視窗說不是本人的，就不能看')
  assert.match(read('pages/chat/chat.js'), /\.\.\.splitPane\(\{ id, remoteView, hub: eventHub, emit, snap: \(\) => snap\.value, bar: \(\) => paneEl\.value\?\.abEl, computed \}\), remoteInputApi,/)
})

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
async function withBar(friend, check) {
  const sent = [], launcher = { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }
  const api = {
    authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [{ node: 'M1', launcher, online: true }] }),
    subagentsQuery: async () => ({}), tasksQuery: async () => ({}), partnerOp: async b => { sent.push(b); return { id: 'op1' } }, partnerOps: async () => ({ ops: [{ id: 'op1', status: 'ok', result: {} }] }),
  }
  const f = { id: 'M1/a', partnerId: 'p_00000000000000007551', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'online', ...friend }
  let bar = null
  const Host = { components: { ActionBar }, setup: () => ({ keep: el => { bar = el }, f, api }), template: '<action-bar :ref="keep" :friend="f" self-node="M1" skin="line" :api="api" :callable="true"></action-bar>' }
  const m = mountComponent(Host)
  await settle(m)
  try { await check({ m, sent, bar, pane: splitPane({ id: f.id, remoteView: null, snap: () => null, bar: () => bar, computed: Vue.computed }) }) } finally { m.unmount() }
}

test('#7551 換班接手：按下去開確認框，不會直接換；進行中會標出來', () => withBar({}, async ({ m, sent, bar, pane }) => {
  assert.equal(bar.opDlg.open, false)
  assert.equal(pane.handoverBusy.value, false)
  pane.handover.value()
  await settle(m)
  assert.deepEqual([bar.opDlg.open, bar.opDlg.item.key], [true, 'handover'])
  assert.deepEqual(sent, [], '還沒確認，什麼都沒送出')
  bar.opRun.handing['M1/a'] = 1
  assert.equal(pane.handoverBusy.value, true)
}))

test('#7551 這位夥伴現在不能換班：不給換班接手，不放按不動的按鈕', () => withBar({ status: 'offline' }, async ({ pane }) => {
  assert.equal(pane.handover.value, null)
}))
