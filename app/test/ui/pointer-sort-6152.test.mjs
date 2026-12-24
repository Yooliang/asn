import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createPointerSort, sortMarks, SORT_START_PX } from '../../ui/lib/core/pointer-sort.mjs'
import { chatTabSortOptions, deviceTabSortOptions } from '../../ui/lib/roster/tab-sort.mjs'
import { createRowPress } from '../../ui/lib/roster/row-press.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const TabsHost = {
  props: { pinned: { type: Array, default: () => [] } },
  setup(props) {
    const { reactive } = globalThis.Vue
    const ui = reactive({ tabs: ['a', 'b', 'c', 'd'], pinnedChat: [...props.pinned] })
    const drag = reactive({ key: '', over: '', after: false })
    const sort = createPointerSort(chatTabSortOptions({ drag, ui }))
    const clicked = reactive([])
    return { ui, drag, sort, clicked }
  },
  template: `<div class="host"><i class="clicked">{{ clicked.join(',') }}</i><div class="ctabs"><div v-for="t in ui.tabs" :key="t" class="ctab" :data-tab="t" :class="{ dragging: drag.key === t, before: drag.over === t && !drag.after, after: drag.over === t && drag.after }"
    @click.capture="sort.swallowClick($event)" @click="clicked.push(t)" @pointerdown="sort.down(t, $event)" @pointermove="sort.move($event)" @pointerup="sort.up($event)" @pointercancel="sort.cancel()">{{ t }}</div></div></div>`,
}

const RailHost = {
  props: { byDevice: { type: Boolean, default: true } },
  setup(props) {
    const { reactive } = globalThis.Vue
    const order = reactive({ list: [] })
    const drag = reactive({ key: '', over: '', after: false })
    const keys = ['H', 'W', 'P', 'G']
    const sort = createPointerSort(deviceTabSortOptions({ drag, selfNode: () => 'H', byDevice: () => props.byDevice, keys: () => keys, setOrder: o => { order.list = o } }))
    return { order, drag, sort, keys }
  },
  template: `<div class="host"><i class="order">{{ order.list.join(',') }}</i><nav class="rail"><button v-for="k in keys" :key="k" class="rtab dev" :data-dev="k" :class="{ dragging: drag.key === k, before: drag.over === k && !drag.after, after: drag.over === k && drag.after }"
    @click.capture="sort.swallowClick($event)" @pointerdown="sort.down(k, $event)" @pointermove="sort.move($event)" @pointerup="sort.up($event)" @pointercancel="sort.cancel()">{{ k }}</button></nav></div>`,
}

const place = (m, sel, axis) => {
  const els = m.findAll(sel)
  els.forEach((el, i) => { el.getBoundingClientRect = () => (axis === 'x' ? { left: i * 100, width: 100, top: 0, height: 30, right: i * 100 + 100, bottom: 30 } : { top: i * 100, height: 100, left: 0, width: 30, right: 30, bottom: i * 100 + 100 }) })
  const box = els[0].parentElement
  box.getBoundingClientRect = () => (axis === 'x' ? { left: 0, right: els.length * 100, top: 0, bottom: 30, width: els.length * 100, height: 30 } : { top: 0, bottom: els.length * 100, left: 0, right: 30, width: 30, height: els.length * 100 })
  return els
}
const order = m => m.findAll('.ctab').map(e => e.textContent.trim())
const clickedText = m => m.find('.clicked').textContent.trim()
const fire = (m, el, type, init = {}, extra = {}) => {
  const ev = new m.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  for (const [k, v] of Object.entries(extra)) Object.defineProperty(ev, k, { value: v })
  el.dispatchEvent(ev)
  return m.nextTick()
}

test('分頁排序：按一下不算拖（沒超過門檻），不排序、點擊照常送出', async () => {
  const m = mountComponent(TabsHost)
  try {
    const [, b] = place(m, '.ctab', 'x')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 150 + SORT_START_PX - 2, clientY: 10 })
    assert.ok(!b.classList.contains('dragging'), '沒超過門檻不進拖曳狀態')
    await m.trigger(b, 'pointerup', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'click')
    assert.deepEqual(order(m), ['a', 'b', 'c', 'd'])
    assert.equal(clickedText(m), 'b', '按一下的點擊照常送出')
  } finally { m.unmount() }
})

test('分頁排序：按住分頁拖過另一個分頁的後半放開，順序改變；放開那一下的 click 不會切換分頁', async () => {
  const m = mountComponent(TabsHost)
  try {
    const [, b, , d] = place(m, '.ctab', 'x')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 200, clientY: 10 })
    assert.ok(b.classList.contains('dragging'), '拖過門檻後標拖曳中')
    await m.trigger(b, 'pointermove', { clientX: 380, clientY: 10 })
    assert.ok(d.classList.contains('after'), '停在最後一個的後半標落點在它後面')
    await m.trigger(b, 'pointerup', { clientX: 380, clientY: 10 })
    await m.trigger(b, 'click')
    assert.deepEqual(order(m), ['a', 'c', 'd', 'b'])
    assert.ok(!m.find('.ctab.dragging') && !m.find('.ctab.before') && !m.find('.ctab.after'), '放開後清掉拖曳狀態')
    assert.equal(clickedText(m), '', '拖完那一下的 click 被吞掉，不會切換分頁')
  } finally { m.unmount() }
})

test('分頁排序：拖完吞掉的只有那一下 click，下一次正常點擊照常切換', async () => {
  const m = mountComponent(TabsHost)
  try {
    const [, b] = place(m, '.ctab', 'x')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 250, clientY: 10 })
    await m.trigger(b, 'pointerup', { clientX: 250, clientY: 10 })
    await m.trigger(b, 'click')
    assert.equal(clickedText(m), '')
    await new Promise(r => setTimeout(r, 5))
    await m.trigger(m.findAll('.ctab').find(e => e.textContent.trim() === 'b'), 'click')
    assert.equal(clickedText(m), 'b', '之後的點擊正常')
  } finally { m.unmount() }
})

test('分頁排序：置頂區與一般區不能互換（拖過去沒有落點、放開也不動）', async () => {
  const m = mountComponent(TabsHost, { pinned: ['a'] })
  try {
    const [a, b] = place(m, '.ctab', 'x')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 220, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 20, clientY: 10 })
    assert.ok(!a.classList.contains('before') && !a.classList.contains('after'), '跨區沒有落點')
    await m.trigger(b, 'pointerup', { clientX: 20, clientY: 10 })
    assert.deepEqual(order(m), ['a', 'b', 'c', 'd'])
  } finally { m.unmount() }
})

test('分頁排序：按 Esc 或系統取消（pointercancel）就放棄，不排序', async () => {
  const m = mountComponent(TabsHost)
  try {
    const [, b] = place(m, '.ctab', 'x')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 380, clientY: 10 })
    m.document.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await m.nextTick()
    assert.ok(!m.find('.ctab.dragging'), 'Esc 清掉拖曳狀態')
    await m.trigger(b, 'pointerup', { clientX: 380, clientY: 10 })
    assert.deepEqual(order(m), ['a', 'b', 'c', 'd'], 'Esc 後放開不排序')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 380, clientY: 10 })
    await m.trigger(b, 'pointercancel')
    assert.ok(!m.find('.ctab.dragging'))
    assert.deepEqual(order(m), ['a', 'b', 'c', 'd'])
  } finally { m.unmount() }
})

function nativeRows(m, kind) {
  const { document } = m
  const drag = { key: '', over: '', after: false }
  const sets = []
  const chat = kind === 'chat'
  const keys = chat ? ['a', 'b', 'c', 'd'] : ['H', 'W', 'P', 'G']
  const ui = { tabs: [...keys], pinnedChat: [] }
  const options = chat
    ? chatTabSortOptions({ drag, ui })
    : deviceTabSortOptions({ drag, selfNode: () => 'H', byDevice: () => true, keys: () => keys, setOrder: o => sets.push(o) })
  const sort = createPointerSort(options)
  const clicks = []
  const box = document.createElement('div')
  const gap = chat ? 2 : 4
  const pos = i => (chat ? { left: i * (100 + gap), width: 100, top: 0, height: 30, right: i * (100 + gap) + 100, bottom: 30 } : { top: i * (100 + gap), height: 100, left: 0, width: 30, right: 30, bottom: i * (100 + gap) + 100 })
  const els = keys.map((k, i) => {
    const el = document.createElement('div')
    el.className = chat ? 'ctab' : 'rtab dev'
    el.dataset[chat ? 'tab' : 'dev'] = k
    el.getBoundingClientRect = () => pos(i)
    el.addEventListener('click', e => sort.swallowClick(e), true)
    el.addEventListener('click', () => clicks.push(k))
    el.addEventListener('pointerdown', e => sort.down(k, e))
    el.addEventListener('pointermove', e => sort.move(e))
    el.addEventListener('pointerup', e => sort.up(e))
    el.addEventListener('pointercancel', () => sort.cancel())
    box.appendChild(el)
    return el
  })
  box.getBoundingClientRect = () => (chat ? { left: 0, right: 4 * (100 + gap), top: 0, bottom: 30, width: 4 * (100 + gap), height: 30 } : { top: 0, bottom: 4 * (100 + gap), left: 0, right: 30, width: 30, height: 4 * (100 + gap) })
  document.body.appendChild(box)
  const fire = (el, type, init = {}) => {
    const ev = new m.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(ev)
    return ev
  }
  const esc = () => document.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  const at = chat ? (x => ({ clientX: x, clientY: 10 })) : (y => ({ clientX: 10, clientY: y }))
  return { els, drag, ui, sets, sort, clicks, fire, esc, at }
}

for (const kind of ['chat', 'rail']) {
  const name = kind === 'chat' ? '分頁' : '設備頁籤'

  test(`${name}排序：按 Esc 取消拖曳後放開，那一下的 click 被吞掉、不排序，下一次點擊照常`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, drag, ui, sets, clicks, fire, esc, at } = nativeRows(m, kind)
      const target = els[1]
      fire(target, 'pointerdown', at(150))
      fire(target, 'pointermove', at(380))
      assert.equal(drag.key, target.dataset.tab ?? target.dataset.dev, '拖曳中')
      esc()
      assert.equal(drag.key, '', 'Esc 清掉拖曳狀態')
      fire(target, 'pointerup', at(380))
      assert.deepEqual(ui.tabs, kind === 'chat' ? ['a', 'b', 'c', 'd'] : ['H', 'W', 'P', 'G'], 'Esc 後放開不排序')
      assert.deepEqual(sets, [], 'Esc 後放開不送出新順序')
      assert.equal(fire(target, 'click').defaultPrevented, true, 'Esc 取消後放開那一下的 click 被吞掉')
      assert.deepEqual(clicks, [], '沒有切換')
      assert.equal(fire(target, 'click').defaultPrevented, false, '只吞那一下，之後的點擊照常')
      assert.equal(clicks.length, 1)
    } finally { m.unmount() }
  })

  test(`${name}排序：按 Esc 後游標沒有放開在原本那個元素上（沒有 pointerup），不留下吞 click 的狀態`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, clicks, fire, esc, at } = nativeRows(m, kind)
      const target = els[1]
      fire(target, 'pointerdown', at(150))
      fire(target, 'pointermove', at(380))
      esc()
      assert.equal(fire(target, 'click').defaultPrevented, false, '沒有放開事件就沒有跟著來的 click，這一下是鍵盤或別的來源，照常送出')
      assert.equal(clicks.length, 1)
    } finally { m.unmount() }
  })

  test(`${name}排序：系統取消（pointercancel）不留下吞 click 的狀態`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, drag, clicks, fire, at } = nativeRows(m, kind)
      const target = els[1]
      fire(target, 'pointerdown', at(150))
      fire(target, 'pointermove', at(380))
      fire(target, 'pointercancel')
      assert.equal(drag.key, '')
      assert.equal(fire(target, 'click').defaultPrevented, false)
      assert.equal(clicks.length, 1)
    } finally { m.unmount() }
  })

  test(`${name}排序：按下後還沒過門檻就在元素外放開，之後沒按鍵滑過去不會開始拖、也不會排序`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, drag, ui, sets, fire, at } = nativeRows(m, kind)
      const target = els[1]
      fire(target, 'pointerdown', at(150))
      fire(m.document.body, 'pointerup', at(150))
      fire(els[2], 'pointermove', at(290))
      assert.equal(drag.key, '', '元素外放開後，沒按鍵滑過其他項不會進入拖曳')
      fire(els[2], 'pointerup', at(290))
      assert.deepEqual(ui.tabs, kind === 'chat' ? ['a', 'b', 'c', 'd'] : ['H', 'W', 'P', 'G'], '順序沒變')
      assert.deepEqual(sets, [], '沒有送出新順序')
    } finally { m.unmount() }
  })

  test(`${name}排序：拖曳中指標被系統收回（lostpointercapture）就放棄，不會卡在拖曳狀態`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, drag, fire, at } = nativeRows(m, kind)
      const target = els[1]
      fire(target, 'pointerdown', at(150))
      fire(target, 'pointermove', at(380))
      assert.notEqual(drag.key, '')
      target.dispatchEvent(new m.window.Event('lostpointercapture'))
      assert.equal(drag.key, '', '指標被收回就清掉拖曳狀態')
    } finally { m.unmount() }
  })

  test(`${name}排序：在兩項中間的縫裡放開，插在這兩項之間，不會被排到最後`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, ui, sets, fire, at } = nativeRows(m, kind)
      const target = els[2]
      const gapAt = kind === 'chat' ? 101 : 102
      fire(target, 'pointerdown', at(kind === 'chat' ? 250 : 260))
      fire(target, 'pointermove', at(gapAt))
      fire(target, 'pointerup', at(gapAt))
      if (kind === 'chat') assert.deepEqual(ui.tabs, ['a', 'c', 'b', 'd'], '縫在 a 與 b 之間，c 插在中間')
      else assert.deepEqual(sets, [['P', 'W', 'G']], '縫在本機與 W 之間，P 插在 W 前面（本機永遠排最前、不在清單裡），不是被排到最後的 W,G,P')
    } finally { m.unmount() }
  })

  test(`${name}排序：結束拖曳後不留下任何事件監聽（放開、系統取消、Esc 再放開、重新按下四種結尾）`, () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const live = new Set()
      const track = (target, label) => {
        const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target)
        const key = (type, fn, opt) => `${label}|${type}|${typeof opt === 'boolean' ? opt : !!opt?.capture}|${fn.toString()}`
        target.addEventListener = (type, fn, opt) => { live.add(key(type, fn, opt)); return add(type, fn, opt) }
        target.removeEventListener = (type, fn, opt) => { live.delete(key(type, fn, opt)); return remove(type, fn, opt) }
      }
      track(m.document, 'document')
      const { els, fire, esc, at } = nativeRows(m, kind)
      els.forEach((el, i) => track(el, 'el' + i))
      const drag = () => { fire(els[1], 'pointerdown', at(150)); fire(els[1], 'pointermove', at(380)) }
      const left = () => [...live].filter(k => /^document\|(keydown|pointerup|pointercancel)\||\|lostpointercapture\|/.test(k))
      drag(); fire(els[1], 'pointerup', at(380))
      assert.deepEqual(left(), [], '放開後清乾淨')
      drag(); fire(els[1], 'pointercancel')
      assert.deepEqual(left(), [], '系統取消後清乾淨')
      drag(); esc(); fire(els[1], 'pointerup', at(380))
      assert.deepEqual(left(), [], 'Esc 後放開也清乾淨')
      drag(); fire(els[1], 'pointerdown', at(150)); fire(els[1], 'pointerup', at(150))
      assert.deepEqual(left(), [], '拖到一半又按下，舊的清掉、新的放開後也清乾淨')
    } finally { m.unmount() }
  })

  test(`${name}排序：拖完吞 click 的旗標，沒有 click 跟著來時下一個事件循環就失效`, async () => {
    const m = mountComponent({ template: '<i></i>' })
    try {
      const { els, clicks, fire, at } = nativeRows(m, kind)
      const target = els[1]
      fire(target, 'pointerdown', at(150))
      fire(target, 'pointermove', at(380))
      fire(target, 'pointerup', at(380))
      await new Promise(r => setTimeout(r, 5))
      assert.equal(fire(target, 'click').defaultPrevented, false, '沒有 click 跟著放開來，之後的點擊（例如鍵盤）照常')
      assert.equal(clicks.length, 1)
    } finally { m.unmount() }
  })
}

test('分頁排序：游標離分頁列太遠就沒有落點；觸控不啟動（觸控另有長按選單）；滑鼠右鍵不啟動', async () => {
  const m = mountComponent(TabsHost)
  try {
    const [, b] = place(m, '.ctab', 'x')
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10 })
    await m.trigger(b, 'pointermove', { clientX: 380, clientY: 300 })
    assert.ok(!m.find('.ctab.before') && !m.find('.ctab.after'), '離分頁列很遠沒有落點')
    await m.trigger(b, 'pointerup', { clientX: 380, clientY: 300 })
    assert.deepEqual(order(m), ['a', 'b', 'c', 'd'])
    await fire(m, b, 'pointerdown', { clientX: 150, clientY: 10 }, { pointerType: 'touch' })
    await m.trigger(b, 'pointermove', { clientX: 300, clientY: 10 })
    assert.ok(!m.find('.ctab.dragging'), '觸控不拖')
    await m.trigger(b, 'pointerup', {})
    await m.trigger(b, 'pointerdown', { clientX: 150, clientY: 10, button: 2 })
    await m.trigger(b, 'pointermove', { clientX: 300, clientY: 10 })
    assert.ok(!m.find('.ctab.dragging'), '右鍵不拖')
  } finally { m.unmount() }
})

test('設備頁籤排序：本機那顆不能拖；拖別台放到另一台的前半，送出 reorderDevice 算出的新順序（本機仍排最前）', async () => {
  const m = mountComponent(RailHost)
  try {
    const [h, w, p] = place(m, '.rtab.dev', 'y')
    await m.trigger(h, 'pointerdown', { clientX: 10, clientY: 50 })
    await m.trigger(h, 'pointermove', { clientX: 10, clientY: 250 })
    assert.ok(!m.find('.rtab.dragging'), '本機不能拖')
    await m.trigger(h, 'pointerup', {})
    await m.trigger(p, 'pointerdown', { clientX: 10, clientY: 250 })
    await m.trigger(p, 'pointermove', { clientX: 10, clientY: 160 })
    assert.ok(w.classList.contains('after'), '落在工作機的下半')
    await m.trigger(p, 'pointermove', { clientX: 10, clientY: 110 })
    assert.ok(w.classList.contains('before'), '落在工作機的上半')
    await m.trigger(p, 'pointerup', {})
    assert.equal(m.find('.order').textContent.trim(), 'P,W,G', '新順序由 reorderDevice 算：P 插到 W 前面，本機不在清單裡（永遠排最前）')
  } finally { m.unmount() }
})

test('設備頁籤排序：不是「依設備」分頁時不能拖', async () => {
  const m = mountComponent(RailHost, { byDevice: false })
  try {
    const [, w] = place(m, '.rtab.dev', 'y')
    await m.trigger(w, 'pointerdown', { clientX: 10, clientY: 150 })
    await m.trigger(w, 'pointermove', { clientX: 10, clientY: 250 })
    assert.ok(!m.find('.rtab.dragging'))
  } finally { m.unmount() }
})

test('接線：list.html 的對話分頁與設備頁籤沒有任何 HTML5 拖放，改接指標事件與吞點擊', () => {
  const html = read('../../ui/pages/list/list.html')
  assert.doesNotMatch(html, /@dragstart|@dragover|@dragend|@drop=|draggable="true"|:draggable=/)
  assert.match(html, /class="ctab" :data-tab="t\.id"/)
  assert.match(html, /@click\.capture="tabSort\.swallowClick\(\$event\)" @pointerdown="tabSort\.down\(t\.id, \$event\)" @pointermove="tabSort\.move\(\$event\)" @pointerup="tabSort\.up\(\$event\)" @pointercancel="tabSort\.cancel\(\)"/)
  assert.match(html, /@click\.capture="deviceSort\.swallowClick\(\$event\)" @pointerdown="deviceSort\.down\(d\.key, \$event\)" @pointermove="deviceSort\.move\(\$event\)" @pointerup="deviceSort\.up\(\$event\)" @pointercancel="deviceSort\.cancel\(\)"/)
  const voice = read('../../ui/pages/list/use-devices-voice.mjs')
  assert.match(voice, /createPointerSort\(chatTabSortOptions\(\{ drag: tabDrop, ui, onStart: \(\) => headTabPress\.up\(\) \}\)\)/)
  assert.match(voice, /createPointerSort\(deviceTabSortOptions\(/)
  assert.match(voice, /onStart: \(\) => headTabPress\.up\(\),\n {4}\}\)\)/)
  assert.doesNotMatch(voice, /dataTransfer/)
})

test('#6190 觸控筆拖過排序門檻但沒超過長按取消距離，停住也不跳長按選單', () => {
  const fakeTimers = () => {
    let now = 0
    let pending = null
    return {
      now: () => now,
      setTimer: (f, t) => { pending = { f, at: now + t }; return 1 },
      clearTimer: () => { pending = null },
      advance: ms => {
        now += ms
        if (pending && now >= pending.at) { const { f } = pending; pending = null; f() }
      },
    }
  }
  const pen = (clientX, clientY) => ({ button: 0, pointerType: 'pen', pointerId: 1, clientX, clientY, currentTarget: {} })
  const run = movePx => {
    const clk = fakeTimers()
    const hits = []
    const press = createRowPress({ ...clk, onLong: t => hits.push(t) })
    const drag = { key: '', over: '', after: false }
    const ui = { tabs: ['a', 'b'], pinnedChat: [] }
    const sort = createPointerSort(chatTabSortOptions({ drag, ui, onStart: () => press.up() }))
    press.down({ tab: 'a' }, pen(100, 10))
    sort.down('a', pen(100, 10))
    press.move(pen(100 + movePx, 10))
    sort.move(pen(100 + movePx, 10))
    clk.advance(600)
    return { hits, drag }
  }
  const held = run(SORT_START_PX - 2)
  assert.deepEqual(held.hits, [{ tab: 'a' }], '沒開始拖時長按照常跳選單')
  const dragged = run(SORT_START_PX + 2)
  assert.equal(dragged.drag.key, 'a', '已開始拖')
  assert.deepEqual(dragged.hits, [], '開始拖就取消長按計時，停住超過半秒也不跳選單')
})

test('網頁版自己那一格的鍵是空字串：沒有在拖的時候不標成拖曳中', () => {
  const idle = { key: '', over: '', after: false }
  assert.deepEqual(Object.values(sortMarks(idle, '', 'dev-')), [false, false, false])
  assert.deepEqual(sortMarks({ key: 'W', over: 'P', after: false }, 'W', 'dev-'), { 'dev-dragging': true, 'dev-drop-before': false, 'dev-drop-after': false })
  assert.deepEqual(sortMarks({ key: 'W', over: 'P', after: false }, 'P', 'tab-'), { 'tab-dragging': false, 'tab-drop-before': true, 'tab-drop-after': false })
  assert.deepEqual(sortMarks({ key: 'W', over: 'P', after: true }, 'P'), { dragging: false, 'drop-before': false, 'drop-after': true })
  assert.deepEqual(Object.values(sortMarks({ key: 'W', over: '', after: false }, '')), [false, false, false])
  assert.match(read('../../ui/pages/list/list.html'), /class="rtab dev" :class="\[\{[^}]*\}, deviceDragClass\(d\.key\)\]"/)
})
