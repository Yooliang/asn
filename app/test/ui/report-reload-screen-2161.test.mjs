import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createReportScheduler } from '../../ui/lib/core/report-reload.mjs'
import { pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

const listJs = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function rig() {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.document = doc
  let listeners = 0
  const add = doc.addEventListener.bind(doc)
  const remove = doc.removeEventListener.bind(doc)
  doc.addEventListener = (...a) => { listeners++; add(...a) }
  doc.removeEventListener = (...a) => { listeners--; remove(...a) }
  const win = { visible: true }
  const screen = windowScreen(pageScreen, async () => win.visible)
  const timers = new Map()
  let id = 1
  let runs = 0
  const sch = createReportScheduler({
    run: async () => { runs++; return 1 },
    everyMs: 60_000,
    setTimer: f => { timers.set(id, f); return id++ },
    clearTimer: k => timers.delete(k),
    isVisible: () => screen.visible(),
    onVisibleChange: fn => screen.onVisibility(fn),
  })
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
  return { doc, win, screen, sch, timers, settle, runs: () => runs, listeners: () => listeners, done: () => { delete globalThis.document } }
}

test('清單頁交進 listScreen：視窗藏起來不重讀，轉可見補一次', async () => {
  const h = rig()
  try {
    h.sch.start({ immediate: false })
    await [...h.timers.values()][0]()
    assert.equal(h.runs(), 1, '看得到：定時那一輪照讀')
    h.win.visible = false
    await h.screen.refresh()
    await [...h.timers.values()][0]()
    await [...h.timers.values()][0]()
    assert.equal(h.runs(), 1, '視窗藏起來（網頁可見狀態沒變）：不讀')
    h.win.visible = true
    await h.screen.refresh()
    await h.settle()
    assert.equal(h.runs(), 2, '轉為可見：補讀一次')
  } finally { h.done() }
})

test('排程停掉時視窗的可見監聽一併取消，重開不累積', () => {
  const h = rig()
  try {
    assert.equal(h.listeners(), 0)
    for (let i = 0; i < 3; i++) {
      h.sch.start({ immediate: false })
      assert.equal(h.listeners(), 1)
      h.sch.stop()
      assert.equal(h.listeners(), 0)
    }
  } finally { h.done() }
})

test('windowScreen.onVisibility 回傳取消函式：取消後視窗狀態變了不再通知', async () => {
  const h = rig()
  try {
    let hits = 0
    const off = h.screen.onVisibility(() => { hits++ })
    assert.equal(typeof off, 'function')
    h.win.visible = false
    await h.screen.refresh()
    assert.equal(hits, 1)
    off()
    h.win.visible = true
    await h.screen.refresh()
    assert.equal(hits, 1)
  } finally { h.done() }
})

test('list.js 呼叫 createReportScheduler 時 isVisible 與 onVisibleChange 取自 listScreen', () => {
  const call = listJs.split('\n').find(l => l.includes('createReportScheduler({'))
  assert.ok(call, '找得到呼叫')
  assert.ok(call.includes('isVisible: () => listScreen.visible()'))
  assert.ok(call.includes('onVisibleChange: fn => listScreen.onVisibility(fn)'))
})
