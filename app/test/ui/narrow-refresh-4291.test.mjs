import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { PTR_LOADING_H, PTR_THRESHOLD, PULL_TEXT, BACKFILL_MAX, BACKFILL_GAP_MS } from '../../ui/lib/mobile/mobile.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const { reactive, computed, nextTick } = probe.Vue
after(() => probe.unmount())
const { createNarrowPtr, createBackfill, makePtrZone } = await import('../../ui/lib/mobile/pull-refresh.mjs')

const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
const touch = y => ({ touches: [{ clientY: y }], cancelable: true, prevented: false, preventDefault() { this.prevented = true } })
const noWait = () => Promise.resolve()

function rig({ top = 0, lock = false, fail = null } = {}) {
  const calls = { refresh: 0 }
  const p = createNarrowPtr({ reactive, enabled: () => true, locked: () => lock, refreshAll: async () => { calls.refresh++; if (fail) throw fail }, wait: noWait })
  p.ptr.el = { scrollTop: top }
  return { p, calls }
}

test('4291 下拉過門檻放開：重整一次，結束後收回', async () => {
  const { p, calls } = rig()
  p.start(touch(0))
  const e = touch(PTR_THRESHOLD * 2 + 10)
  p.move(e)
  assert.equal(e.prevented, true)
  assert.equal(p.ptr.phase, 'ready')
  const done = p.end()
  assert.equal(p.ptr.phase, 'loading')
  assert.equal(p.ptr.h, PTR_LOADING_H)
  await done
  assert.equal(calls.refresh, 1)
  assert.equal(p.ptr.h, 0)
  assert.equal(p.ptr.phase, 'idle')
})

test('4291 沒拉到門檻、不在最上面、左右滑動中：都不重整', async () => {
  const a = rig()
  a.p.start(touch(0)); a.p.move(touch(40)); await a.p.end()
  assert.equal(a.calls.refresh, 0)
  assert.equal(a.p.ptr.h, 0)
  const b = rig({ top: 30 })
  b.p.start(touch(0)); b.p.move(touch(400)); await b.p.end()
  assert.equal(b.calls.refresh, 0)
  const c = rig({ lock: true })
  c.p.start(touch(0)); c.p.move(touch(400)); await c.p.end()
  assert.equal(c.calls.refresh, 0)
})

test('4291 重整進行中不再開第二次', async () => {
  const { p, calls } = rig()
  p.start(touch(0)); p.move(touch(400))
  const first = p.end()
  p.start(touch(0)); p.move(touch(400)); await p.end()
  await first
  assert.equal(calls.refresh, 1)
})

test('4291 下拉小機器人真的掛載並顯示字樣', async () => {
  const ptr = reactive({ h: 80, ratio: 1, phase: 'ready', dragging: false })
  const m = mountComponent(makePtrZone({ computed }), { ptr })
  assert.ok(m.find('.narrow-ptr.ready'))
  assert.equal(m.find('.narrow-ptr-tx').textContent, PULL_TEXT.ready)
  m.unmount()
})

test('4291 補往來：只補沒有最後一句話的，依畫面順序、每位一次、有上限', async () => {
  const last = { a: '嗨', b: '', c: '' }
  const synced = []
  const run = createBackfill({
    order: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    lastOf: id => last[id] ?? '',
    syncHistory: async id => { synced.push(id) },
    signedIn: () => true, wait: noWait
  })
  await run()
  await run()
  assert.deepEqual(synced, ['b', 'c'])
  const many = Array.from({ length: BACKFILL_MAX + 20 }, (_, i) => ({ id: 'x' + i }))
  const n = []
  await createBackfill({ order: () => many, lastOf: () => '', syncHistory: async id => { n.push(id) }, signedIn: () => true, wait: noWait })()
  assert.equal(n.length, BACKFILL_MAX)
})

test('4291 補往來：沒登入不打後台；同時只跑一輪', async () => {
  const synced = []
  const run = createBackfill({ order: () => [{ id: 'a' }], lastOf: () => '', syncHistory: async id => { synced.push(id) }, signedIn: () => false, wait: noWait })
  await run()
  assert.deepEqual(synced, [])
  let release
  const gate = new Promise(r => { release = r })
  const runs = []
  const slow = createBackfill({ order: () => [{ id: 'a' }, { id: 'b' }], lastOf: () => '', syncHistory: async id => { runs.push(id); await gate }, signedIn: () => true, wait: noWait })
  const first = slow()
  await slow()
  release(); await first
  assert.deepEqual(runs, ['a', 'b'])
})

test('4291 窄版名單接線：list.html 掛下拉區與觸控、list.js 接重整與補往來', () => {
  const html = read('list.html')
  assert.match(html, /<ptr-zone v-if="paneOnly !== ''" :ptr="narrowPtr\.ptr"><\/ptr-zone>/)
  assert.match(html, /class="list" :ref="el => \(narrowPtr\.ptr\.el = el\)" @touchstart\.passive="narrowPtr\.start" @touchmove="narrowPtr\.move" @touchend="narrowPtr\.end" @touchcancel="narrowPtr\.cancel"/)
  const js = read('list.js')
  assert.match(js, /createNarrowPtr\(\{[^\n]*core\.refreshRoster\(\)[^\n]*core\.pull\('manual'\)/)
  assert.match(js, /createBackfill\(\{[\s\S]*?syncHistory: id => core\.syncHistory\(id, \{ background: true \}\)/)
  assert.match(js, /app\.component\('ptr-zone', makePtrZone/)
  assert.match(js, /^\s+narrowPtr,$/m)
})

test('4291 取消觸控：過了門檻也只復原，不重整', async () => {
  const { p, calls } = rig()
  p.start(touch(0)); p.move(touch(400))
  assert.equal(p.ptr.phase, 'ready')
  p.cancel()
  assert.equal(calls.refresh, 0)
  assert.equal(p.ptr.h, 0)
  assert.equal(p.ptr.phase, 'idle')
  assert.equal(p.ptr.dragging, false)
  await p.end()
  assert.equal(calls.refresh, 0)
})

test('4291 重整丟錯：busy 復原、下拉區收回、log 一行', async () => {
  const { p } = rig({ fail: new Error('壞了') })
  const logs = []
  const orig = console.info
  console.info = (...a) => logs.push(a.join(' '))
  try {
    p.start(touch(0)); p.move(touch(400))
    await p.end()
  } finally { console.info = orig }
  assert.equal(p.ptr.busy, false)
  assert.equal(p.ptr.h, 0)
  assert.equal(p.ptr.phase, 'idle')
  assert.deepEqual(logs, ['[ASN] 窄版下拉重整失敗 壞了'])
  p.start(touch(0)); p.move(touch(400))
  assert.equal(p.ptr.phase, 'ready')
})

test('4291 補往來間隔：相鄰兩位之間等 BACKFILL_GAP_MS、最後一位後不必等、每位一次、群組不補', async () => {
  const events = []
  const gaps = []
  const friends = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const run = createBackfill({
    order: () => friends,
    lastOf: () => '',
    syncHistory: async id => { events.push('sync:' + id) },
    signedIn: () => true,
    wait: async ms => { gaps.push(ms); events.push('wait') }
  })
  await run()
  await run()
  assert.deepEqual(events.filter(x => x !== 'wait'), ['sync:a', 'sync:b', 'sync:c'])
  assert.deepEqual(events.slice(0, 4), ['sync:a', 'wait', 'sync:b', 'wait'])
  assert.ok(gaps.length >= 2 && gaps.every(ms => ms === BACKFILL_GAP_MS))
  assert.equal(events.at(-1), 'sync:c')
  assert.equal(gaps.length, 2)
})

test('4291 補往來：list.js 排除群組、只補自己的夥伴', () => {
  const js = read('list.js')
  assert.match(js, /own\.has\(f\.id\) && !isRoomChat\(f\.id\)/)
})
