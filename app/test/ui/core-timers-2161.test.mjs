// #2161 第②塊：核心的名單與收信定時器「背景放慢、離線暫停、恢復時補跑」。
// 真的跑 AsnCore；時鐘與定時器用 node 的假時鐘，後台、畫面與網路用假的。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createDmState, withPairs } from '../../ui/lib/chat/pair-transport.mjs'
import { createListPace } from '../../ui/lib/core/paced-query.mjs'
import { pageNetwork, pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

const HOUR = 3_600_000
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }

async function boot(t, { visible = true, onLine = true, isActive = null } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 })
  const n = { list: 0, inbox: 0, readSync: 0 }
  const net = { onLine, fail: false }
  const win = { visible }
  const fired = { focus: [], vis: [], online: [], offline: [] }
  const call = async (k, body) => { n[k]++; if (net.fail) throw new Error('連線失敗'); return body }
  const sent = { n: 0 }
  const core = new AsnCore({
    ...(isActive ? { isActive } : {}),
    transport: { list: () => call('list', { members: [] }), inbox: () => call('inbox', { messages: [] }), ack: async () => {}, send: async () => ({}), readSync: () => call('readSync', { marks: {} }), sentStatus: async () => { sent.n++; return [] } },
    store: { load: async () => null, save: async () => {} }, selfNode: 'T', windowName: 'me',
    screen: { visible: () => win.visible, onFocus: f => fired.focus.push(f), onVisibility: f => fired.vis.push(f) },
    network: { online: () => net.onLine, onOnline: f => fired.online.push(f), onOffline: f => fired.offline.push(f) },
  })
  await core.start()
  await settle()
  t.after(() => core.stop())
  // 一秒一步，讓非同步的查詢在下一個定時器之前做完
  const during = async ms => {
    const before = { ...n }
    for (let i = 0; i < ms / 1000; i++) { t.mock.timers.tick(1000); await settle() }
    return Object.fromEntries(Object.keys(n).map(k => [k, n[k] - before[k]]))
  }
  const fire = async name => { for (const f of fired[name]) f(); await settle() }
  const delta = async body => { const before = { ...n }; await body(); return Object.fromEntries(Object.keys(n).map(k => [k, n[k] - before[k]])) }
  return { core, n, net, win, during, fire, delta, sent }
}

test('看得到：名單每小時 60 次、收信 30 次；沒未讀沒待送已讀不打（#5114）', async t => {
  const h = await boot(t)
  assert.deepEqual(await h.during(HOUR), { list: 60, inbox: 30, readSync: 0 })
})

test('看不到：名單每小時 12 次，收信維持 30 次；沒未讀沒待送已讀不打（#5114）', async t => {
  const h = await boot(t, { visible: false })
  assert.deepEqual(await h.during(HOUR), { list: 12, inbox: 30, readSync: 0 })
})

test('看不到但有紅點：已讀仍每分鐘同步一次（別台讀過，系統匣數字才消得快）', async t => {
  const h = await boot(t, { visible: false })
  h.core.friends.set('N/p_0123456789abcdef0123', { id: 'N/p_0123456789abcdef0123', node: 'N', partnerId: 'p_0123456789abcdef0123', unread: 2 })
  const got = await h.during(4 * 60_000)
  assert.equal(got.list, 0)
  assert.equal(got.readSync, 4)
})

test('離線：名單與收信停打，只每 5 分鐘試一次', async t => {
  const h = await boot(t)
  h.net.onLine = false; h.net.fail = true
  await h.fire('offline')
  const got = await h.during(HOUR)
  assert.equal(got.list, 12)
  assert.ok(got.inbox >= 10 && got.inbox <= 12, `收信保底次數 ${got.inbox}`)
})

test('網路狀態誤報離線（請求其實會成功）：第一次試成功後照常查', async t => {
  const h = await boot(t, { onLine: false })
  const got = await h.during(HOUR)
  assert.deepEqual([got.list, got.inbox], [60, 30])
})

test('誤報被抓到之後，下一次離線事件起重新相信它', async t => {
  const h = await boot(t, { onLine: false })
  h.net.fail = true
  await h.fire('offline')
  assert.equal((await h.during(HOUR)).list, 12)
})

test('恢復連線：名單與收信立刻補查；剛失敗過不受 30 秒限制', async t => {
  const h = await boot(t)
  h.net.onLine = false; h.net.fail = true
  await h.fire('offline')
  await h.core.refreshRoster(); await h.core.pull('bell')   // 離線中剛失敗過一次
  h.net.onLine = true; h.net.fail = false
  const got = await h.delta(() => h.fire('online'))
  assert.deepEqual([got.list, got.inbox], [1, 1])
})

test('恢復連線事件：剛成功查過就不重打', async t => {
  const h = await boot(t)
  const got = await h.delta(() => h.fire('online'))
  assert.deepEqual([got.list, got.inbox], [0, 0])
})

test('回到前景：距上次滿 30 秒立刻補查，連續切換只打一次', async t => {
  const h = await boot(t, { visible: false })
  await h.during(45_000)
  h.win.visible = true
  const got = await h.delta(async () => { await h.fire('focus'); await h.fire('vis'); await h.fire('focus') })
  assert.deepEqual([got.list, got.inbox], [1, 1])
})

test('停止之後前景與網路事件不再查', async t => {
  const h = await boot(t)
  await h.during(45_000)
  await h.core.stop()
  const got = await h.delta(async () => { await h.fire('focus'); await h.fire('online') })
  assert.deepEqual([got.list, got.inbox], [0, 0])
})

// ---- 兩個入口的接線：把原文那幾行抽出來真的執行 ----
const src = f => fs.readFileSync(new URL(`../../ui/pages/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const block = (s, from, to) => { const a = s.indexOf(from), b = s.indexOf(to, a); assert.ok(a >= 0 && b > a, `找得到「${from}」到「${to}」`); return s.slice(a, b + to.length) }
const construct = (code, env) => {
  let opts
  const Core = class { constructor(o) { opts = o } }
  new Function(...Object.keys(env), 'AsnCore', code.replace(/^export /gm, ''))(...Object.values(env), Core)
  return opts
}
const listPace = createListPace()
const info = { node: 'T', window_name: 'me', old_names: [], poll_ms: 120_000, roster_ms: 60_000 }

test('電腦版：主視窗藏起來算看不到，分開模式開著對話或設定視窗算看得到', async () => {
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.window = new EventTarget()
  try {
    const win = { visible: true }, sess = { wins: [], panelWins: [] }
    const code = block(src('list/core-roster.mjs'), 'const rosterScreen', '\n})\n')
    const o = construct(code, { caps: { push: false }, listPace, windowScreen, pageScreen, pageNetwork, windowApi: { mainVisible: async () => win.visible }, sess, transport: {}, chatsStore: {}, saveHealth: { watchStore: (_, s) => s }, createDmState, withPairs, info, chatShownId: async () => false, chatWatchedId: async () => false, isPhone: false, isWeb: false, PHONE_BACKLOG_AFTER_MS: 300000 })
    const shown = async () => { await o.screen.refresh(); return o.screen.visible() }
    assert.deepEqual([o.network, o.listPace], [pageNetwork, listPace])
    assert.equal(await shown(), true)
    win.visible = false
    assert.equal(await shown(), false)
    sess.wins = ['N/p']
    assert.equal(await shown(), true)
    sess.wins = []; sess.panelWins = ['setting']
    assert.equal(await shown(), true)
  } finally { delete globalThis.document; delete globalThis.window }
})

test('電腦版：視窗藏起來時寄出狀態不查，回前景補查一次', async t => {
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.window = new EventTarget()
  try {
    const shell = { visible: true }, sess = { wins: [], panelWins: [] }
    const code = block(src('list/core-roster.mjs'), 'const rosterScreen', '\n})\n')
    const o = construct(code, { caps: { push: false }, listPace, windowScreen, pageScreen, pageNetwork, windowApi: { mainVisible: async () => shell.visible }, sess, transport: {}, chatsStore: {}, saveHealth: { watchStore: (_, s) => s }, createDmState, withPairs, info, chatShownId: async () => false, chatWatchedId: async () => false, isPhone: false, isWeb: false, PHONE_BACKLOG_AFTER_MS: 300000 })
    const h = await boot(t, { isActive: o.isActive })
    h.core.logs.set('f', [{ k: 'me', id: 'a', t: Date.now() - 1000 }])
    shell.visible = false
    await o.screen.refresh()
    await h.during(60_000)
    assert.equal(h.sent.n, 0, '藏起來不查')
    shell.visible = true
    await o.screen.refresh()
    const before = h.sent.n
    await h.during(15_000)
    assert.equal(h.sent.n - before, 1, '回前景補查一次')
  } finally { delete globalThis.document; delete globalThis.window }
})

test('電腦版：核心的寄出狀態判斷取自 rosterScreen（縮到系統匣算看不到）', async () => {
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.window = new EventTarget()
  try {
    const win = { visible: true }, sess = { wins: [], panelWins: [] }
    const code = block(src('list/core-roster.mjs'), 'const rosterScreen', '\n})\n')
    const o = construct(code, { caps: { push: false }, listPace, windowScreen, pageScreen, pageNetwork, windowApi: { mainVisible: async () => win.visible }, sess, transport: {}, chatsStore: {}, saveHealth: { watchStore: (_, s) => s }, createDmState, withPairs, info, chatShownId: async () => false, chatWatchedId: async () => false, isPhone: false, isWeb: false, PHONE_BACKLOG_AFTER_MS: 300000 })
    assert.equal(typeof o.isActive, 'function')
    win.visible = false
    await o.screen.refresh()
    assert.equal(o.isActive(), false)
    win.visible = true
    await o.screen.refresh()
    assert.equal(o.isActive(), true)
  } finally { delete globalThis.document; delete globalThis.window }
})
