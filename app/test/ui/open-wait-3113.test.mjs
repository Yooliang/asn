// #3113：開窗中的暫時列與 codex 僅顯示列。一開始只有「開啟中」；確定窗開出來才放「終端」並起算 1 分鐘；滿 1 分鐘才說話。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { OPEN_WAIT_MS, SLOW_OPEN_TEXT, openWaitQuery, openWaitView, pendingHandover, probeOpenWait } from '../../ui/lib/launch/open-wait.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'

const src = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const pend = pendingFriend({ node: 'n1', device: 'PC', name: '小皮', profileId: 'pi', mode: 'local', launchDisplay: 'foreground', t0: 1 })
const proc = { id: 'n1/proc:42', node: 'n1', agent: 'codex · 小扣 #42（前景）', nick: 'codex · 小扣', entryKind: 'process', engine: 'codex' }
const PANE = { id: '7', name: '小皮', since_ms: 1000 }
const SENTENCE = '超過 1 分鐘還沒連上，可能停在登入或詢問畫面，請按「終端」處理。'

test('一開始只有「開啟中」：沒有鈕、沒有任何提醒', () => {
  assert.equal(pend.psm, '開啟中')
  assert.deepEqual(openWaitView(pend, null, { now: 10 * OPEN_WAIT_MS }), { show: true, label: '開啟中', button: '', note: '' })
})

test('窗開出來才放「終端」，從開成那一刻起算；滿 1 分鐘才出那一句', () => {
  const st = { pane: PANE, since: 1000, failed: false }
  assert.equal(OPEN_WAIT_MS, 60_000)
  assert.equal(SLOW_OPEN_TEXT, SENTENCE)
  assert.deepEqual(openWaitView(pend, st, { now: 1000 + OPEN_WAIT_MS - 1 }), { show: true, label: '開啟中', button: '終端', note: '' })
  assert.equal(openWaitView(pend, st, { now: 1000 + OPEN_WAIT_MS }).note, SENTENCE)
})

test('起算時間：用後端給的開成時間；沒給就用第一次看到窗的時間，之後不重算', async () => {
  const api = since => ({ pane: async () => ({ ...PANE, since_ms: since }) })
  assert.equal((await probeOpenWait(api(555), { name: 'x' }, null, { now: () => 9000 })).since, 555)
  const first = await probeOpenWait(api(null), { name: 'x' }, null, { now: () => 9000 })
  assert.equal((await probeOpenWait(api(null), { name: 'x' }, first, { now: () => 99_000 })).since, 9000)
  const none = await probeOpenWait({ pane: async () => null }, { name: 'x' }, null, { now: () => 9000 })
  assert.equal(none.since, null, '窗還沒開出來不起算')
})

test('查窗失敗：畫面講白話，原文進 log 且只記一次', async () => {
  const lines = [], api = { pane: async () => { throw new Error('boom') } }
  const a = await probeOpenWait(api, { name: 'x' }, null, { log: l => lines.push(l) })
  await probeOpenWait(api, { name: 'x' }, a, { log: l => lines.push(l) })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /boom/)
  assert.match(openWaitView(pend, a, {}).note, /查不到它的終端視窗/)
})

test('只找這台的暫時列與 codex 僅顯示列；別台、pi 僅顯示列不找', () => {
  assert.deepEqual(openWaitQuery(pend, 'n1'), { typed: '小皮' })
  assert.deepEqual(openWaitQuery(proc, 'n1'), { pid: 42 })
  assert.equal(openWaitQuery(pend, 'n2'), null)
  assert.equal(openWaitQuery({ ...proc, engine: 'pi' }, 'n1'), null)
})

test('僅顯示列：沒認到窗不顯示；那位夥伴已在名單上（連上了）什麼都不跳', () => {
  const st = { pane: { ...PANE, name: '小扣' }, since: 1000, failed: false }, now = 1000 + OPEN_WAIT_MS
  assert.equal(openWaitView(proc, null, { now }).show, false)
  assert.equal(openWaitView(proc, st, { now }).note, SENTENCE)
  const friends = [{ node: 'n1', agent: '小扣', nick: '小扣', partnerId: 'p_0123456789abcdef0123', status: 'online' }]
  assert.deepEqual(openWaitView(proc, st, { friends, now }), { show: false, label: '', button: '', note: '' })
})

test('暫時列消失：認得出那位就換過去，開不起來就只收掉', () => {
  const friends = [{ id: 'n1/p_0123456789abcdef0123', node: 'n1', agent: '小皮', partnerId: 'p_0123456789abcdef0123', status: 'online' }]
  assert.deepEqual(pendingHandover([pend], [pend], friends), [])
  assert.deepEqual(pendingHandover([pend], [], friends), [{ from: pend.id, to: friends[0].id }])
  assert.deepEqual(pendingHandover([pend], [], []), [{ from: pend.id, to: null }])
})

test('畫面：標題列右側「終端」、下面說明；一開始沒有鈕也沒有說明', async () => {
  globalThis.Vue = Vue
  const { OpenWaitPane } = await import('../../ui/lib/term/open-wait-pane.mjs')
  const render = (state, now) => renderToString(Vue.createSSRApp({ ...OpenWaitPane, props: [], setup: () => ({ friend: pend, view: openWaitView(pend, state, { now }), open: false, on: false, plain: s => s }) }))
  const start = await render(null, 0)
  assert.match(start, /開啟中/)
  assert.doesNotMatch(start, /<button|超過 1 分鐘/)
  const slow = await render({ pane: PANE, since: 0 }, OPEN_WAIT_MS)
  assert.match(slow, /margin-left:\s*auto[\s\S]*>終端<\/button>[\s\S]*超過 1 分鐘還沒連上/)
})

test('接線：點得進暫時列、對話區掛這一塊、查窗走 term_view_pane、不代按任何鍵', () => {
  const open = src('pages/list/chat-open.mjs')
  assert.match(open, /startsWith\('pending:'\)\) return openPendingChat\(id\)/)
  assert.match(open, /pendingHandover\(before, list, friends\.value\)/)
  assert.match(src('pages/list/core-roster.mjs'), /\.\.\.pendingRows\.value\]/)
  const tpl = src('lib/chat/chatpane/template.mjs')
  assert.match(tpl, /<open-wait-pane v-if="friend && friend\.pending"/)
  assert.match(tpl, /<open-wait-pane v-if="friend\.entryKind === 'process'"/)
  assert.match(src('lib/core/tauri.mjs'), /pane: \(\{ typed, pid \}\) => invoke\('term_view_pane'/)
  assert.doesNotMatch(src('lib/term/open-wait-pane.mjs') + src('lib/launch/open-wait.mjs'), /\.input\(|send_line|sendKeys/)
})

test('不在畫面上的分頁不呼叫 api.pane；切回畫面馬上問一次', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const scope = Vue.effectScope()
  globalThis.Vue = { ...Vue, onMounted: f => f(), onBeforeUnmount: f => Vue.onScopeDispose(f) }
  t.after(() => { scope.stop(); globalThis.Vue = Vue })
  const { OpenWaitPane } = await import('../../ui/lib/term/open-wait-pane.mjs')
  let calls = 0
  const props = Vue.reactive({ friend: pend, friends: [], selfNode: 'n1', active: false, api: { pane: async () => { calls++; return null } } })
  scope.run(() => OpenWaitPane.setup(props, { emit: () => {} }))
  t.mock.timers.tick(10_000)
  assert.equal(calls, 0)
  props.active = true
  await Vue.nextTick()
  assert.equal(calls, 1)
})

test('查窗失敗而後端講的是白話：畫面照那句，使用者才知道要做什麼', async () => {
  for (const why of ['有兩個同名的夥伴視窗，先關掉其中一個', '這位夥伴的視窗已經結束了']) {
    const st = await probeOpenWait({ pane: async () => { throw why } }, { typed: 'x' }, null, { log: () => {} })
    assert.equal(openWaitView(pend, st, {}).note, why)
  }
  const raw = await probeOpenWait({ pane: async () => { throw '讀不到：os error 5' } }, { typed: 'x' }, null, { log: () => {} })
  assert.match(openWaitView(pend, raw, {}).note, /查不到它的終端視窗/)
})

test('開成時間早於這一列的舊同名窗不認', async () => {
  const api = { pane: async () => ({ ...PANE, since_ms: 500 }) }
  assert.equal((await probeOpenWait(api, { typed: 'x' }, null, { after: 1000 })).pane, null)
  assert.equal((await probeOpenWait(api, { typed: 'x' }, null, { after: 400 })).pane.id, '7')
  assert.match(src('lib/term/open-wait-pane.mjs'), /after: props\.friend\.launchSince/)
})

test('連上時只在原地換分頁，不把 ASN 拉到前面', () => {
  const open = src('pages/list/chat-open.mjs')
  const swap = open.slice(open.indexOf('function swapPendingTab'), open.indexOf('export async function openPanel'))
  assert.match(swap, /swapPendingTab\(from, to\)/)
  assert.doesNotMatch(swap, /showMain|openChat\(/)
  assert.match(src('pages/chat/chat.js'), /to && document\.hasFocus\(\)/)
})

test('暫時列換成夥伴分頁時，人沒在看這扇窗就不標已讀', async () => {
  const { readFileSync } = await import('node:fs')
  const s = readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8').replace(/\r/g, '')
  const part = s.slice(s.indexOf('const readIfWatching'), s.indexOf('export async function openPanel'))
  assert.match(part, /if \(id && document\.hasFocus\(\)\) core\.markRead\(id\)/)
  assert.equal(part.match(/core\.markRead/g).length, 1, '換分頁、收分頁都要走 readIfWatching')
  assert.doesNotMatch(part, /closeOneChatTab\(/)
})
