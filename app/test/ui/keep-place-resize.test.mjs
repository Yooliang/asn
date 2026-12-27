import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

let ChatPane
{
  const warm = mountComponent({ render: () => null })
  try { ({ ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')) } finally { warm.unmount() }
}
const friend = { id: 'P/甲', nick: '甲', status: 'online', known: true, node: 'P', agent: '甲', partnerId: 'p_00000000000000000001' }
const log = Array.from({ length: 40 }, (_, i) => ({ k: i % 2 ? 'me' : 'them', id: `m${i}`, text: `第${i}則`, t: 1_800_000_000_000 + i }))
const settle = async m => { for (let i = 0; i < 4; i++) { await m.flush?.(); await new Promise(r => setTimeout(r)) } }

async function withPane(run) {
  const saved = globalThis.ResizeObserver, seen = []
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.on = new Set(); seen.push(this) }
    observe(el) { this.on.add(el) }
    disconnect() { this.on.clear() }
  }
  const m = mountComponent(ChatPane, { friend, log, active: true })
  try {
    await settle(m)
    const el = m.find('.msgs'), rows = () => [...el.querySelectorAll('.msg[data-i]')]
    const box = { w: 800, h: 600, top: 0 }
    const rowH = i => 40 + (i % 5) * Math.round(24_000 / box.w)
    const topOf = i => Array.from({ length: i }, (_, n) => rowH(n)).reduce((a, b) => a + b, 0)
    const total = () => topOf(rows().length)
    Object.defineProperties(el, {
      clientWidth: { get: () => box.w, configurable: true }, clientHeight: { get: () => box.h, configurable: true }, scrollHeight: { get: total, configurable: true },
      scrollTop: { get: () => box.top, set: v => { box.top = Math.max(0, Math.min(v, total() - box.h)) }, configurable: true },
    })
    el.getBoundingClientRect = () => ({ top: 100, bottom: 100 + box.h })
    for (const [i, r] of rows().entries()) r.getBoundingClientRect = () => { const top = 100 + topOf(i) - box.top; return { top, bottom: top + rowH(i) } }
    const scroll = () => el.dispatchEvent(new (el.ownerDocument.defaultView.Event)('scroll'))
    const notice = () => { for (const o of seen) if (o.on.has(el)) o.cb([]) }
    notice(); el.scrollTop = 1e9; scroll()
    const place = () => { const i = rows().findIndex(r => r.getBoundingClientRect().bottom > 100); return [i, Math.round(rows()[i].getBoundingClientRect().top - 100)] }
    await run({ box, place, scroll, total, scrollTo: v => { el.scrollTop = v; scroll() }, resize: async (w, h = box.h) => { Object.assign(box, { w, h }); el.scrollTop = box.top; notice(); await settle(m) } })
  } finally { m.unmount(); if (saved) globalThis.ResizeObserver = saved; else delete globalThis.ResizeObserver }
}

test('往上捲在看舊訊息時拉窄、拉寬視窗：還停在同一則', async () => {
  await withPane(async ({ box, place, scrollTo, scroll, resize }) => {
    scrollTo(1010)
    const at = place(), top = box.top
    assert.ok(at[0] > 5)
    for (const [w, h] of [[400], [300, 370], [800, 600], [400], [800]]) {
      await resize(w, h)
      scroll()
      assert.deepEqual(place(), at, `寬 ${w}`)
    }
    assert.equal(box.top, top)
  })
})

test('變窄時先到的是捲動事件：一樣停在同一則', async () => {
  await withPane(async ({ box, place, scrollTo, scroll }) => {
    scrollTo(1010)
    const at = place()
    box.w = 400
    scroll()
    assert.deepEqual(place(), at)
  })
})

test('停在最底的，拉窄還是停在最底', async () => {
  await withPane(async ({ box, total, resize }) => {
    await resize(400)
    assert.equal(box.top, total() - box.h)
  })
})
