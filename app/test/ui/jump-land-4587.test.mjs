import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { JUMP_LAND_LIMITS, createJumpLand, jumpLandStart, jumpLandStep } from '../../ui/lib/chat/jump-land.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const runSteps = samples => {
  let state = jumpLandStart()
  return samples.map(sample => {
    const step = jumpLandStep(state, sample)
    state = step.state
    return step.action
  })
}
const still = (top, offset, n) => Array.from({ length: n }, () => ({ top, offset }))

test('#4587 跳轉判定：平滑捲動中經過中央不算落地，停穩偏離才校正，校正後置中就停', () => {
  const moving = runSteps([{ top: 1700, offset: -1300 }, { top: 1200, offset: -800 }, { top: 460, offset: -60 }, { top: 400, offset: 0 }, { top: 300, offset: 100 }])
  assert.deepEqual(moving, ['wait', 'wait', 'wait', 'wait', 'wait'])
  const settled = runSteps([...still(460, -60, JUMP_LAND_LIMITS.minFrames), ...still(400, 0, 3)])
  assert.equal(settled[JUMP_LAND_LIMITS.minFrames - 1], 'correct')
  assert.deepEqual(settled.slice(-3), ['wait', 'wait', 'done'])
  const early = runSteps(still(460, -60, JUMP_LAND_LIMITS.minFrames - 1))
  assert.ok(early.every(action => action === 'wait'), '平滑捲動還沒開始前的靜止不能誤判成落地')
})

test('#4587 跳轉判定有界：貼齊邊界校正不動就停，幀數與校正次數都有上限，目標消失就停', () => {
  const clamped = runSteps([...still(0, 120, JUMP_LAND_LIMITS.minFrames), ...still(0, 120, 5)])
  assert.equal(clamped.filter(action => action === 'correct').length, 1)
  assert.equal(clamped.at(-1), 'done')
  let state = jumpLandStart()
  let corrections = 0
  let action = 'wait'
  for (let frame = 0; frame < JUMP_LAND_LIMITS.maxFrames + 50 && action !== 'done'; frame++) {
    const top = frame * 10
    const step = jumpLandStep(state, { top, offset: frame % 2 ? 80 : -80 })
    state = step.state
    action = step.action
    if (action === 'correct') corrections++
  }
  assert.equal(action, 'done')
  assert.ok(state.frame <= JUMP_LAND_LIMITS.maxFrames, `最多檢查 ${JUMP_LAND_LIMITS.maxFrames} 幀，實際 ${state.frame}`)
  assert.ok(corrections <= JUMP_LAND_LIMITS.maxCorrections)
  let centeredState = jumpLandStart()
  let centeredAction = 'wait'
  for (let frame = 0; frame < 200 && centeredAction !== 'done'; frame++) {
    const step = jumpLandStep(centeredState, { top: frame * 10, offset: 0 })
    centeredState = step.state
    centeredAction = step.action
  }
  assert.equal(centeredAction, 'done')
  assert.ok(centeredState.frame <= 180, `置中但一直移動最多檢查 180 幀，實際 ${centeredState.frame}`)
  assert.equal(jumpLandStep(jumpLandStart(), { gone: true }).action, 'done')
  assert.equal(jumpLandStep(jumpLandStart(), { top: Number.NaN, offset: 10 }).action, 'done')
})

function fakeLand() {
  const queue = new Map()
  let seq = 0
  const land = createJumpLand({
    raf: fn => { const id = ++seq; queue.set(id, fn); return id },
    cancelRaf: id => queue.delete(id),
  })
  const pump = (n = 1) => { for (let i = 0; i < n && queue.size; i++) { const [id, fn] = queue.entries().next().value; queue.delete(id); fn() } }
  return { land, pump, queued: () => queue.size }
}

function fakeBoxEl() {
  const listeners = new Map()
  const box = {
    scrollTop: 1700,
    isConnected: true,
    getBoundingClientRect: () => ({ top: 0, height: 300 }),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) },
    fire: type => listeners.get(type)?.(),
    listenerCount: () => listeners.size,
  }
  const el = {
    isConnected: true,
    calls: [],
    getBoundingClientRect: () => ({ top: 550 - box.scrollTop - 50, height: 100 }),
    scrollIntoView(opts) {
      el.calls.push(opts.behavior)
      if (opts.behavior === 'auto') box.scrollTop = 400
    },
  }
  return { box, el }
}

test('#4587 落地校正控制器：版面移位讓平滑跳轉停偏 60px，停穩後即時校正到中央並收乾淨', () => {
  const { land, pump, queued } = fakeLand()
  const { box, el } = fakeBoxEl()
  let active = 0
  assert.equal(land.start(box, el, { onActive: () => active++ }), true)
  for (const top of [1200, 800, 460]) { box.scrollTop = top; pump() }
  pump(30)
  assert.deepEqual(el.calls, ['auto'])
  assert.equal(box.scrollTop, 400)
  assert.equal(land.active, false)
  assert.equal(queued(), 0)
  assert.equal(box.listenerCount(), 0)
  assert.ok(active > 0)
})

test('#4587 落地校正控制器：使用者一捲就停，新跳轉取代舊的，目標被移除就停', () => {
  const { land, pump, queued } = fakeLand()
  const { box, el } = fakeBoxEl()
  box.scrollTop = 460
  land.start(box, el)
  pump(5)
  box.fire('wheel')
  pump(40)
  assert.deepEqual(el.calls, [], '使用者捲動後不再校正')
  assert.equal(land.active, false)
  assert.equal(queued(), 0)
  land.start(box, el)
  pump(3)
  const next = fakeBoxEl()
  next.box.scrollTop = 460
  land.start(next.box, next.el)
  pump(40)
  assert.deepEqual(el.calls, [], '被新跳轉取代的舊目標不再校正')
  assert.deepEqual(next.el.calls, ['auto'])
  const gone = fakeBoxEl()
  land.start(gone.box, gone.el)
  gone.el.isConnected = false
  pump(3)
  assert.equal(land.active, false)
  assert.deepEqual(gone.el.calls, [])
})

const ROW = 100, VIEW = 300, TARGET = 5
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
let cp = null
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { cp = el } }) } }

async function openPane() {
  const log = Array.from({ length: 20 }, (_, i) => ({ k: 'them', id: `t${i}`, seq: i + 1, text: `第 ${i + 1} 則`, t: 1000 + i }))
  log.push({ k: 'me', id: 'mine', seq: 21, text: '收到', t: 2000, reply: { author: '甲', excerpt: `第 ${TARGET + 1} 則` } })
  let props
  const m = mountComponent(Shell, V => (props = V.reactive({ friend, log, noBar: true })))
  for (let i = 0; i < 4; i++) await m.nextTick()
  const box = m.find('.msgs')
  let top = 1800
  Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: v => { top = Math.max(0, Math.min(v, 1800)) } })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 2100 })
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => VIEW })
  box.getBoundingClientRect = () => ({ top: 0, height: VIEW, bottom: VIEW })
  const calls = []
  for (const el of m.findAll('.msgs .msg[data-i]')) {
    const at = Number(el.getAttribute('data-i'))
    el.getBoundingClientRect = () => ({ top: at * ROW - top, height: ROW, bottom: at * ROW - top + ROW })
    el.scrollIntoView = opts => {
      calls.push({ at, behavior: opts.behavior })
      top = at * ROW + ROW / 2 - VIEW / 2 + (opts.behavior === 'smooth' ? 60 : 0)
    }
  }
  const queue = new Map()
  let seq = 0
  const realRaf = globalThis.requestAnimationFrame
  const realCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = fn => { const id = ++seq; queue.set(id, fn); return id }
  globalThis.cancelAnimationFrame = id => queue.delete(id)
  const pump = (n = 60) => { for (let i = 0; i < n && queue.size; i++) { const [id, fn] = queue.entries().next().value; queue.delete(id); fn() } }
  const close = () => {
    globalThis.requestAnimationFrame = realRaf
    globalThis.cancelAnimationFrame = realCancel
    m.unmount()
  }
  return { m, box, calls, pump, top: () => top, close, log, props }
}

test('#4587 真掛對話區點引用：平滑跳轉停偏 60px 後自動校正到中央', async () => {
  const p = await openPane()
  try {
    cp.jumpTo(p.log.at(-1), p.log.length - 1)
    assert.deepEqual(p.calls, [{ at: TARGET, behavior: 'smooth' }])
    assert.equal(p.top(), TARGET * ROW + ROW / 2 - VIEW / 2 + 60)
    p.pump()
    assert.deepEqual(p.calls, [{ at: TARGET, behavior: 'smooth' }, { at: TARGET, behavior: 'auto' }])
    assert.equal(p.top(), TARGET * ROW + ROW / 2 - VIEW / 2)
  } finally { p.close() }
})

test('#4587 真掛對話區點編號：平滑跳轉停偏 60px 後自動校正到中央，使用者捲動就停', async () => {
  const p = await openPane()
  try {
    const refEl = { getAttribute: key => ({ 'data-ref': 'group', 'data-n': String(TARGET + 1) })[key] ?? null }
    cp.onBodyClick({ target: { closest: sel => (sel === '.msg-ref[data-ref]' ? refEl : null) }, preventDefault() {} })
    assert.deepEqual(p.calls, [{ at: TARGET, behavior: 'smooth' }])
    p.pump(5)
    p.box.dispatchEvent(new globalThis.Event('wheel'))
    p.pump()
    assert.deepEqual(p.calls, [{ at: TARGET, behavior: 'smooth' }], '使用者捲動後不再校正')
    cp.onBodyClick({ target: { closest: sel => (sel === '.msg-ref[data-ref]' ? refEl : null) }, preventDefault() {} })
    p.pump()
    assert.deepEqual(p.calls.at(-1), { at: TARGET, behavior: 'auto' })
    assert.equal(p.top(), TARGET * ROW + ROW / 2 - VIEW / 2)
  } finally { p.close() }
})

test('#4587 真掛對話區跳轉後換夥伴：舊對話的落地校正停掉，不拉新對話', async () => {
  const p = await openPane()
  try {
    cp.jumpTo(p.log.at(-1), p.log.length - 1)
    p.pump(5)
    p.props.friend = { ...friend, id: 'M1/p2', nick: '乙' }
    await p.m.nextTick()
    p.pump()
    assert.deepEqual(p.calls, [{ at: TARGET, behavior: 'smooth' }])
  } finally { p.close() }
})
