import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeRelayApi } from '../../ui/lib/core/tauri.mjs'
import { DEMO_CHATS } from '../../../site_demo/lib/demo-backend.mjs'
import { pageShimSource } from '../../../site_demo/lib/page-shim.mjs'
import { DEFAULT_TABLE, DEMO } from '../../../site_demo/lib/screens.mjs'
import { tableAt } from '../smoke/lib/scenario-page.mjs'
import { injectSource } from '../smoke/smoke-inject.mjs'
import { withTableCodes } from '../smoke/smoke-codes.mjs'

const demoInvoke = scenario => {
  const table = withTableCodes({ ...DEFAULT_TABLE, ...tableAt({ name: 'demo-home', state: DEMO.state, page: DEMO.page }), ...DEMO.patch })
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  const ctx = vm.createContext({
    console, setTimeout, setInterval, clearInterval, URLSearchParams, URL, location: { search: '', href: 'http://demo/', origin: 'http://demo' }, localStorage: storage, sessionStorage: storage,
    addEventListener() {}, document: { addEventListener() {}, documentElement: { dataset: {} } }, HTMLElement: class {}, Element: class {},
  })
  vm.runInContext(`globalThis.window = globalThis; window.parent = window;${pageShimSource({ backend: injectSource(table), steps: [], skins: ['aero'], scenario })}`, ctx)
  return async (cmd, args) => { const r = await ctx.__TAURI__.core.invoke(cmd, args); return r === undefined ? r : JSON.parse(JSON.stringify(r)) }
}

const demoCore = async () => {
  const core = new AsnCore({ transport: makeRelayApi(demoInvoke(true)), store: { load: async () => null, save: async () => {} }, selfNode: 'P', windowName: '測試機-ASN', pollMs: 1e9, rosterMs: 1e9, statusPollMs: 1e9, log: () => {} })
  await core.refreshRoster()
  const friend = (node, agent) => [...core.friends.values()].find(f => f.node === node && f.agent === agent)
  return { core, friend }
}

test('#7069 示範站首頁：三位夥伴的對話打開都有內容，順序是舊的在前', async () => {
  const { core, friend } = await demoCore()
  for (const [key, rows] of Object.entries(DEMO_CHATS)) {
    const f = friend(...key.split('|'))
    assert.ok(f, `示範名單要有 ${key}`)
    assert.equal(await core.syncHistory(f.id, { force: true }), rows.length)
    assert.deepEqual(core.logOf(f.id).map(m => [m.k, m.text]), rows.map(r => [r.dir, r.body]))
  }
})

test('#7069 示範站送出訊息：留在對話裡、標成已送達，重讀往來記錄不會多一則；別人的對話不受影響', async () => {
  const { core, friend } = await demoCore()
  const f = friend('Q', '審稿'), other = friend('P', 'demo')
  await core.syncHistory(f.id, { force: true })
  assert.deepEqual(await core.send(f.id, '明天早上寄'), { ok: true })
  await core.refreshSentStatus('force')
  await core.syncHistory(f.id, { force: true })
  const mine = core.logOf(f.id).filter(m => m.text === '明天早上寄')
  assert.equal(mine.length, 1)
  assert.equal(core.logOf(f.id).at(-1).text, '明天早上寄')
  assert.ok(mine[0].deliveredAt)
  await core.syncHistory(other.id, { force: true })
  assert.equal(core.logOf(other.id).length, DEMO_CHATS['P|demo'].length)
})

test('#7069 示範站傳送震動：成功，對話留一行紀錄，沒有英文指令名', async () => {
  const { core, friend } = await demoCore()
  const f = friend('P', '報表')
  assert.deepEqual(await core.nudge(f.id), { ok: true })
  const last = core.logOf(f.id).at(-1)
  assert.equal(last.nudge, true)
  assert.doesNotMatch(last.text, /command|relay_/)
})

test('#7069 往上看更早的往來：到底就停', async () => {
  const { core, friend } = await demoCore()
  const f = friend('P', 'demo')
  await core.syncHistory(f.id, { force: true })
  assert.equal((await core.loadOlder(f.id)).more, false)
  assert.equal(core.logOf(f.id).length, DEMO_CHATS['P|demo'].length)
})

test('#7069 只有首頁那一頁接上會記住訊息的假後台，其他單格照各自的假資料', async () => {
  const rows = await demoInvoke(false)('relay_chat_history', { node: 'P', agent: 'demo' })
  assert.deepEqual(rows, { messages: [] })
})
