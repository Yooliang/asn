import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanRuns, doingView, doneRuns, earlierText, joinRuns, liveRun, spanText, stepText, tookText } from '../../ui/lib/partner/doing.mjs'
import { entriesOf, cleanRow } from '../../ui/lib/chat/history.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import doing from '../smoke/probes/doing.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const T0 = 1_000_000
const step = (k, f, d, s) => ({ k, f, d, s })
const raw = (more = {}) => ({ mail: 'm1', age: 50_000, idle: 0, took: null, n: 1, steps: [step('edit', '報價單.xlsx', '', 'doing')], ...more })
const one = more => cleanRuns([raw(more)], T0)[0]
const view = (more, later = 0) => doingView(one(more), T0 + later)

test('#9256 那一行說得出正在做什麼、第幾步、過了多久，跟著時間走', () => {
  assert.deepEqual(view({ n: 3 }), { head: '正在改「報價單.xlsx」', sub: '第 3 步・50 秒', still: false, cut: false })
  assert.equal(view({ n: 3 }, 45_000).sub, '第 3 步・1 分 35 秒')
  assert.deepEqual(view({ n: 0, steps: [], age: 2_000 }), { head: '收到了，正在想怎麼做', sub: '2 秒', still: false, cut: false })
})

test('#9334 拍照的情境：那一行放著半分鐘，字也不會變', () => {
  const shown = doing.scenarios.flatMap(sc => Object.values(doing.table(sc).partner_doing.values)).flat().map(r => liveRun(cleanRuns([r], T0))).filter(Boolean)
  assert.equal(shown.length, 6)
  for (const run of shown) assert.deepEqual(doingView(run, T0 + 30_000), doingView(run, T0))
})

test('#9256 兩步中間：剛做完先留著那一步，停久一點改說在想下一步', () => {
  const steps = [step('read', 'a.md', '', 'done')]
  assert.equal(view({ steps }, 1_000).head, '正在讀「a.md」')
  assert.equal(view({ steps }, 4_000).head, '正在想下一步')
  assert.equal(view({ steps: [step('run', '', 'x', 'doing'), step('read', 'a.md', '', 'done')] }, 9_000).head, '正在執行指令', '還有別的在做就說那一個')
})

test('#9256 久沒動靜只標時間，不說它停住了', () => {
  const v = view({ n: 4, steps: [step('run', '', 'x', 'doing')] }, 130_000)
  assert.deepEqual(v, { head: '正在執行指令', sub: '第 4 步・2 分鐘沒有新動作', still: true, cut: false })
  assert.equal(view({ n: 0, steps: [] }, 7_500_000).sub, '2 小時 5 分沒有新動作')
})

test('#9256 做完、沒成功、正在做的說法分得開；認不得的一律說在用工具，不把代號印出來', () => {
  const say = (k, f, s) => stepText(one({ steps: [step(k, f, '', s)] }).steps[0])
  assert.deepEqual(['doing', 'done', 'failed'].map(s => say('read', 'a.md', s)), ['正在讀「a.md」', '讀了「a.md」', '讀「a.md」沒有成功'])
  assert.equal(say('run', '不該有的檔名', 'done'), '執行了指令')
  for (const k of ['mcp__x', 'constructor', undefined]) assert.equal(say(k, 'secret', 'doing'), '正在用工具')
})

test('#9256 更新併進同一輪：進行中換成做完；晚到的舊快照不會把做完的又變回進行中', () => {
  const going = cleanRuns([raw()], T0), done = cleanRuns([raw({ took: 60_000 })], T0)
  assert.equal(liveRun(joinRuns([], going)).mail, 'm1')
  assert.equal(liveRun(joinRuns(going, done)), null)
  assert.equal(joinRuns(going, done).length, 1)
  assert.equal(liveRun(joinRuns(going, done).concat()), null)
  assert.equal(joinRuns(cleanRuns([raw()], T0), done).filter(r => r.took === null).length, 0, '先問的比較晚回來')
  assert.equal(joinRuns([], cleanRuns(Array.from({ length: 30 }, (_, i) => raw({ mail: `m${i}`, took: 1 })), T0)).length, 20)
  assert.deepEqual(cleanRuns([null, {}, 5, { mail: '' }], T0), [])
  assert.deepEqual(cleanRuns('x', T0), [])
})

test('#9256 「做了幾步」只掛在回那封信的第一則上', () => {
  const runs = cleanRuns([raw({ took: 108_000, n: 4 }), raw({ mail: 'm2', took: 5, n: 0, steps: [] })], T0)
  const log = [{ k: 'me', id: 'm1' }, { k: 'them', id: 'a', re: 'm1' }, { k: 'them', id: 'b', re: 'm1' }, { k: 'them', id: 'c', re: 'm2' }, { k: 'them', id: 'd' }]
  const got = doneRuns(runs, log)
  assert.deepEqual([...got.keys()].map(m => m.id), ['a'], '第二則不重複、沒有步驟的不掛')
  assert.equal(tookText(got.get(log[1])), '做了 4 步・1 分 48 秒')
  assert.equal(earlierText(runs[0]), '更早的 3 步沒有列出來')
  assert.equal(earlierText(one()), '')
  assert.equal(spanText(3_900_000), '1 小時 5 分')
})

test('#9256 補回來的對話紀錄也知道是回哪一封', () => {
  const id = n => `00000000-0000-4000-8000-00000000000${n}`
  const row = cleanRow({ id: id(2), dir: 'them', body: '好了', created_at: '2026-12-31T01:00:00Z', reply_to: id(1) })
  assert.equal(entriesOf(row)[0].re, id(1))
  assert.equal('re' in entriesOf({ ...row, replyTo: null })[0], false)
})

const PARTNER = 'p_' + 'a'.repeat(20)
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friendOf = (o = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: '小吉', engine: 'gemini', status: 'busy', partnerId: PARTNER, usage: null, ...o })
const hubOf = () => {
  const fns = new Set()
  return { subscribe: (evt, fn) => { if (evt !== 'partner-doing') return () => {}; fns.add(fn); return () => fns.delete(fn) }, readyFor: async () => {}, push: p => fns.forEach(f => f(p)), count: () => fns.size }
}
async function mountPane(friend, partnerDoing, log = []) {
  let props
  const hub = hubOf()
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend, log, noBar: true, selfNode: 'M1', eventHub: hub, agentApi: { partnerDoing } })))
  await settle(m)
  return { m, hub, props, text: () => m.find('.asn-doing')?.textContent.replace(/\s+/g, ' ') ?? '' }
}

test('#9256 對話裡：開著就看得到、跟著事件變、點開才有指令、做完收掉換成一行', async () => {
  const asks = []
  const p = await mountPane(friendOf(), async id => { asks.push(id); return [raw({ steps: [step('run', '', 'python 檢查.py', 'doing')] })] })
  try {
    assert.deepEqual(asks, [PARTNER])
    assert.match(p.text(), /正在執行指令/)
    assert.doesNotMatch(p.text(), /python/)
    p.m.find('.asn-doing-top').click()
    await settle(p.m)
    assert.match(p.text(), /python 檢查\.py/)
    p.hub.push({ partner_id: PARTNER, runs: [raw({ n: 2 })] })
    await settle(p.m)
    assert.match(p.text(), /正在改「報價單\.xlsx」/)
    p.hub.push({ partner_id: 'p_' + 'b'.repeat(20), runs: [raw({ mail: '別位', steps: [step('web', '', '', 'doing')] })] })
    await settle(p.m)
    assert.doesNotMatch(p.text(), /上網/, '別位夥伴的不能混進來')
    p.hub.push({ partner_id: PARTNER, runs: [raw({ n: 2, took: 61_000 })] })
    p.props.log = [{ k: 'me', id: 'm1', text: '改一下', t: 1 }, { k: 'them', id: 'r1', re: 'm1', text: '改好了', t: 2 }]
    await settle(p.m)
    assertNoEl(p.m, '.doing-row', '做完要收掉')
    assert.match(p.m.find('.asn-doing-done').textContent, /做了 2 步・1 分 1 秒/)
  } finally { p.m.unmount() }
  assert.equal(p.hub.count(), 0, '關掉對話要退訂')
})

test('#9256 連著兩封：前一封做完、下一封馬上開始，前一封照樣收成一行', async () => {
  const log = [{ k: 'me', id: 'm1', text: '一', t: 1 }, { k: 'me', id: 'm2', text: '二', t: 2 }, { k: 'them', id: 'r1', re: 'm1', text: '好了', t: 3 }]
  const p = await mountPane(friendOf(), async () => [raw()], log)
  try {
    p.hub.push({ partner_id: PARTNER, runs: [raw({ took: 61_000 }), raw({ mail: 'm2', steps: [step('read', 'a.md', '', 'doing')] })] })
    await settle(p.m)
    assert.match(p.text(), /正在讀「a\.md」/)
    assert.match(p.m.find('.asn-doing-done').textContent, /做了 1 步・1 分 1 秒/)
  } finally { p.m.unmount() }
})

test('#9256 別台電腦的夥伴、沒有這個入口的平台：不問、不顯示', async () => {
  const asks = []
  const far = await mountPane(friendOf({ node: 'M2' }), async id => { asks.push(id); return [raw()] })
  try { assert.equal(asks.length, 0); assertNoEl(far.m, '.doing-row') } finally { far.m.unmount() }
  const old = await mountPane(friendOf(), undefined)
  try { assertNoEl(old.m, '.doing-row') } finally { old.m.unmount() }
})
