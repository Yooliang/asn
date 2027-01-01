import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanRuns, doingView } from '../../ui/lib/partner/doing.mjs'
import { createFarDoing } from '../../ui/lib/partner/doing-far.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { fakeTime, linkWorld, settle as spin, until } from '../helpers/web-link-rig.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const PARTNER = 'p_' + 'a'.repeat(20)
const step = (k, f, s) => ({ k, f, d: '', s })
const raw = (more = {}) => ({ mail: 'm1', age: 50_000, idle: 0, took: null, n: 1, steps: [step('edit', '報價單.xlsx', 'doing')], ...more })
const news = (runs, all = false, more = {}) => ({ node: 'M2', partner_id: PARTNER, all, runs, ...more })

test('#9256 斷線：說剛才在做什麼、連上後接著顯示，不說它停住', () => {
  const say = steps => doingView(cleanRuns([raw({ steps })], 0)[0], 500_000, true)
  assert.deepEqual(say([step('edit', '報價單.xlsx', 'doing')]), { head: '剛才在改「報價單.xlsx」', sub: '連線中斷，連上後接著顯示', still: false, cut: true })
  assert.equal(say([step('run', '不該有', 'done')]).head, '剛才在執行指令')
  assert.equal(say([]).head, '剛才在想怎麼做')
})

function rig(answer) {
  const time = fakeTime(), asks = [], seen = [], cuts = []
  const far = createFarDoing({
    who: { node: 'M2', partnerId: PARTNER }, ask: async req => { asks.push(req.fresh); return await answer(asks.length) },
    onRuns: (runs, all) => seen.push([runs.length, all]), onCut: v => { if (cuts.at(-1) !== v) cuts.push(v) }, setTimer: time.set, clearTimer: time.clear, log: () => {},
  })
  return { time, asks, seen, cuts, far, start: async () => { far.start(); await time.pass(0) } }
}

test('#9256 開著才問，每三十秒續一次；關掉就不再問、不再收', async () => {
  const r = rig(async () => ({ reached: true }))
  await r.start()
  r.far.hear(news([raw()], true))
  await r.time.pass(29_000)
  assert.deepEqual([r.asks, r.seen], [[true], [[1, true]]])
  await r.time.pass(2_000)
  assert.deepEqual(r.asks, [true, false])
  r.far.hear(news([raw()], false, { node: 'M3' }))
  r.far.hear(news([raw()], false, { partner_id: 'p_' + 'b'.repeat(20) }))
  assert.equal(r.seen.length, 1, '別台、別位的不收')
  r.far.stop()
  r.far.hear(news([raw()]))
  await r.time.pass(600_000)
  assert.deepEqual([r.asks.length, r.seen.length], [2, 1])
})

test('#9256 送不到、自己斷線、問了沒回：都標斷線；連回來整份重問', async () => {
  let reached = true
  const r = rig(async () => { if (reached === null) throw new Error('offline'); return { reached } })
  await r.start()
  r.far.hear(news([raw()], true))
  r.far.hear({ up: false })
  assert.deepEqual(r.cuts, [false, true])
  r.far.hear({ up: true })
  await r.time.pass(0)
  r.far.hear(news([], true))
  assert.deepEqual([r.asks, r.cuts.at(-1), r.seen.at(-1)], [[true, true], false, [0, true]])
  reached = null
  await r.time.pass(31_000)
  assert.equal(r.cuts.at(-1), true)
  reached = true
  await r.time.pass(30_000)
  assert.equal(r.asks.at(-1), true, '上次沒問到，這次要整份')
  r.far.hear(news([raw()], true))
  assert.equal(r.cuts.at(-1), false)
  await r.time.pass(39_000)
  assert.equal(r.cuts.at(-1), true, '問到了卻沒有回')
})

test('#9256 步驟比「送到了」的回話先到：已經有回音，不標斷線', async () => {
  let reply
  const r = rig(() => new Promise(done => { reply = done }))
  await r.start()
  r.far.hear(news([raw()], true))
  reply({ reached: true })
  await spin()
  await r.time.pass(29_000)
  assert.deepEqual(r.cuts, [false])
  await r.time.pass(2_000)
  reply({ reached: true })
  await spin()
  await r.time.pass(9_000)
  assert.deepEqual(r.cuts, [false, true], '下一次真的沒回，還是要標')
})

test('#9256 舊版的那台不會回：問兩次沒回就放慢，也不標斷線', async () => {
  const r = rig(async () => ({ reached: true }))
  await r.start()
  await r.time.pass(100_000)
  assert.equal(r.asks.length, 3)
  await r.time.pass(200_000)
  assert.equal(r.asks.length, 3)
  await r.time.pass(100_000)
  assert.deepEqual([r.asks.length, r.cuts], [4, []])
})

test('#9256 放慢以後那台又回了：三十秒後就再問，不等五分鐘', async () => {
  const r = rig(async () => ({ reached: true }))
  await r.start()
  await r.time.pass(61_000)
  assert.equal(r.asks.length, 3)
  r.far.hear(news([raw()], true))
  await r.time.pass(29_000)
  assert.equal(r.asks.length, 3)
  await r.time.pass(2_000)
  assert.equal(r.asks.length, 4)
  r.far.hear(news([raw()], true))
  await r.time.pass(30_000)
  assert.equal(r.asks.length, 5, '之後照平常的步調')
})

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

test('#9256 手機與網頁的對話：看得到別台夥伴的步驟，斷線換樣子，接回來做完就收掉；別種引擎不問', async () => {
  const fns = new Set(), asks = []
  const push = async p => { fns.forEach(f => f(p)); await settle(m) }
  const friend = { id: 'M2/p1', node: 'M2', agent: 'a', nick: '小吉', engine: 'grok', status: 'busy', partnerId: PARTNER, usage: null }
  let props
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend, log: [], noBar: true, selfNode: 'PHONE',
    eventHub: { subscribe: (evt, fn) => { if (evt !== 'partner-doing') return () => {}; fns.add(fn); return () => fns.delete(fn) }, readyFor: async () => {} },
    doingApi: { doingWatch: async req => { asks.push(req); return { reached: true } } } })))
  const text = () => m.find('.asn-doing')?.textContent.replace(/\s+/g, ' ') ?? ''
  try {
    await settle(m)
    assert.deepEqual(asks, [{ node: 'M2', partnerId: PARTNER, fresh: true }])
    assertNoEl(m, '.doing-row')
    await push(news([raw()], true))
    assert.match(text(), /正在改「報價單\.xlsx」.*第 1 步・50 秒/)
    await push({ up: false })
    assert.match(text(), /剛才在改「報價單\.xlsx」.*連線中斷，連上後接著顯示/)
    assert.ok(m.find('.asn-doing.is-cut'))
    await push({ up: true })
    assert.equal(asks.length, 2)
    await push(news([raw({ took: 61_000 })], true))
    assertNoEl(m, '.doing-row')
    await push(news([raw({ mail: 'm2' })]))
    assert.match(text(), /正在改/)
    await push(news([], true))
    assertNoEl(m, '.doing-row', '那台重開過，舊的一輪不留著')
    props.friend = { ...friend, id: 'M2/p2', engine: 'claude', partnerId: 'p_' + 'c'.repeat(20) }
    await settle(m)
    assert.equal(asks.length, 2)
  } finally { m.unmount() }
  assert.equal(fns.size, 0)
})

test('#9256 網頁：連線送來的步驟，兩個分頁都收到，不當成門鈴去拉信；斷線與接回也說一聲', async () => {
  const w = linkWorld()
  try {
    const got = [[], []]
    for (const list of got) { const tab = w.tab(); await tab.host.listen('partner-doing', p => list.push(p)); await spin() }
    await w.sockets[0].accept()
    await spin()
    for (const t of w.tabs) t.rings.length = 0
    w.sockets[0].push({ v: 1, t: 'doing', node: 'M2', partner: PARTNER, all: true, runs: [raw()] })
    await until(() => got[1].some(p => p.runs))
    await spin()
    for (const list of got) assert.deepEqual(list, [{ up: true }, news([raw()], true)])
    assert.deepEqual(w.tabs.map(t => t.rings), [[], []])
    w.sockets[0].drop(1006)
    await until(() => got[1].length === 3)
    for (const list of got) assert.deepEqual(list.at(-1), { up: false })
  } finally { w.end() }
})
