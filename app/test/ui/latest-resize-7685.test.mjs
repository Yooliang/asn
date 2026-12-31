import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

let ChatPane
{
  const warm = mountComponent({ render: () => null })
  try { ({ ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')) } finally { warm.unmount() }
}
const friend = { id: 'P/甲', nick: '甲', status: 'online', known: true, node: 'P', agent: '甲', partnerId: 'p_00000000000000000001' }
const log = Array.from({ length: 5 }, (_, i) => ({ k: 'them', id: `m${i}`, text: `第${i}則`, t: 1_800_000_000_000 + i }))
const settle = async m => { for (let i = 0; i < 4; i++) { await m.flush?.(); await new Promise(r => setTimeout(r)) } }

async function withPane(run, props = {}) {
  const saved = globalThis.ResizeObserver, seen = []
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.on = new Set(); seen.push(this) }
    observe(el) { this.on.add(el) }
    disconnect() { this.on.clear() }
  }
  const m = mountComponent(ChatPane, { friend, log, active: true, ...props })
  try {
    await settle(m)
    const el = m.find('.msgs')
    const box = { w: 400, h: 600, content: 2000, top: 1400 }
    const clamp = v => Math.max(0, Math.min(v, el.scrollHeight - box.h))
    Object.defineProperties(el, {
      clientWidth: { get: () => box.w, configurable: true }, clientHeight: { get: () => box.h, configurable: true }, scrollHeight: { get: () => box.content + 50 * el.querySelectorAll('.att-acts').length, configurable: true },
      scrollTop: { get: () => box.top, set: v => { box.top = clamp(v) }, configurable: true },
    })
    const scroll = () => el.dispatchEvent(new (el.ownerDocument.defaultView.Event)('scroll'))
    const watching = () => seen.filter(o => o.on.has(el))
    const notice = () => { for (const o of watching()) o.cb([]) }
    const resize = async (next) => {
      Object.assign(box, next)
      box.top = clamp(box.top)
      notice()
      await settle(m)
    }
    notice()
    scroll()
    await run({ box, resize, scroll, notice, watching, settle: () => settle(m), gap: () => el.scrollHeight - box.h - box.top, clamp, el, m })
  } finally { m.unmount(); if (saved) globalThis.ResizeObserver = saved; else delete globalThis.ResizeObserver }
  assert.equal(seen.some(o => o.on.size), false, '關掉對話後不再盯大小')
}

test('#7685 停在最底時，鍵盤升起來、視窗拉窄，還看得到最後一則', async () => {
  await withPane(async ({ resize, watching, gap }) => {
    assert.equal(watching().length, 1, '訊息區的大小有人盯')
    assert.equal(gap(), 0)
    await resize({ h: 370 })
    assert.equal(gap(), 0, '變矮')
    await resize({ w: 300, content: 2600 })
    assert.equal(gap(), 0, '變窄，每則變高')
    await resize({ h: 600 })
    assert.equal(gap(), 0, '鍵盤收起來')
  })
})

test('#7685 往上捲在看舊訊息的，大小變了不拉到最底', async () => {
  await withPane(async ({ box, resize, scroll }) => {
    box.top = 500
    scroll()
    await resize({ h: 370 })
    assert.equal(box.top, 500)
    await resize({ w: 300, content: 2600 })
    assert.equal(box.top, 500)
  })
})

test('#7685 拉寬後內容變短、輸入列又變高：先到的是捲動事件也不會誤認成往上捲', async () => {
  await withPane(async ({ box, scroll, notice, settle, gap }) => {
    Object.assign(box, { w: 900, content: 1500, top: 900, h: 390 })
    scroll()
    assert.equal(gap(), 0, '捲動事件先到')
    notice()
    await settle()
    assert.equal(gap(), 0)
  })
})

test('#7685 畫面停在 AI 問的那一題（不在最底）：鍵盤升起來，題目不被捲走', async () => {
  await withPane(async ({ box, resize, scroll }) => {
    Object.assign(box, { content: 2300, top: 1500 })
    scroll()
    await resize({ h: 370 })
    assert.equal(box.top, 1500)
  })
})

test('#7685 LINE 外觀打好幾行：量輸入框高度時訊息區被推動，不會誤認成往上捲', async () => {
  await withPane(async ({ m, box, clamp, resize, scroll, settle, gap }) => {
    const ta = m.find('textarea')
    Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => {
      if (ta.style.height === '0px') { const h = box.h; box.h += 62; box.top = clamp(box.top); box.h = h }
      return 62
    } })
    const type = async text => { ta.value = text; await m.trigger(ta, 'input'); await settle(); scroll() }
    await type('一\n二')
    assert.notEqual(ta.style.height, '0px')
    assert.equal(gap(), 0, '同一行裡再打一個字')
    await resize({ h: 578 })
    assert.equal(gap(), 0, '再換一行，輸入框變高')
    box.top = 500
    scroll()
    await type('一\n二三')
    assert.equal(box.top, 500, '往上捲在看舊訊息的不動')
  }, { skin: 'line' })
})

test('#7685 最後一則是照片：照片載好、下面多出一排鈕，還停在最底', async () => {
  const id = '61111111-1111-4111-8111-111111111111'
  const photo = { id, kind: 'image', name: '風景.webp', mime: 'image/webp', bytes: 1000, width: 800, height: 600, expiresAt: Date.now() + 864e5 }
  let give = null
  const photoApi = { fetch: () => new Promise(r => { give = r }), save: async () => null }
  await withPane(async ({ el, settle, gap }) => {
    assert.equal(el.querySelectorAll('.att-acts').length, 0, '還沒載好沒有那排鈕')
    assert.ok(give, '捲到的照片要去載')
    give({ data_url: 'data:image/webp;base64,AAAA' })
    await settle()
    assert.equal(el.querySelectorAll('.att-acts').length, 1)
    assert.equal(gap(), 0)
  }, { photoApi, log: [...log, { k: 'them', id: 'p1', text: '〔照片〕風景.webp', t: 1_800_000_000_100, photos: [photo] }] })
})
