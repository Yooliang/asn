import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIST_PANE_W, LIST_PANE_MIN_W, LIST_PANE_MAX_W, CHAT_MIN_W, clampListPaneW, listPaneMaxW, normalizeListPaneW } from '../../ui/lib/roster/merge.mjs'
import { createListPaneDrag, LIST_PANE_W_KEY } from '../../ui/lib/roster/list-pane-drag.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const read = f => fs.readFileSync(path.join(UI, f), 'utf8')
const storeOf = init => {
  const m = new Map(Object.entries(init ?? {}))
  return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }
}
const fakeTarget = () => {
  const ls = new Map()
  return {
    ls,
    addEventListener: (t, f) => ls.set(t, [...(ls.get(t) ?? []), f]),
    removeEventListener: (t, f) => ls.set(t, (ls.get(t) ?? []).filter(x => x !== f)),
    fire: (t, e) => { for (const f of [...(ls.get(t) ?? [])]) f(e) },
  }
}
const fakeEl = () => {
  const el = {
    ...fakeTarget(),
    captured: null,
    released: null,
    setPointerCapture: id => { el.captured = id },
    releasePointerCapture: id => { el.released = id },
    ownerDocument: fakeTarget(),
  }
  return el
}
const down = (drag, el, x = 100, id = 1) => drag.down({ button: 0, pointerId: id, clientX: x, currentTarget: el, preventDefault() {} })

test('#6316 寬度夾在 260～480、預設 300、壞值與空字串回預設', () => {
  assert.equal(LIST_PANE_W, 300); assert.equal(LIST_PANE_MIN_W, 260); assert.equal(LIST_PANE_MAX_W, 480)
  assert.equal(clampListPaneW(100), 260)
  assert.equal(clampListPaneW(999), 480)
  assert.equal(clampListPaneW(350.4), 350)
  for (const v of [undefined, null, NaN, 'x', '', '  ']) assert.equal(normalizeListPaneW(v), 300, String(v))
  assert.equal(normalizeListPaneW('420'), 420)
})

test('#6316 右側對話不窄於 360：視窗窄時最大值自動縮小', () => {
  assert.equal(CHAT_MIN_W, 360)
  assert.equal(clampListPaneW(480, 800), 800 - 360 - 6)
  assert.equal(clampListPaneW(480, 1200), 480)
  assert.equal(clampListPaneW(480, 500), 260)
  assert.equal(listPaneMaxW(700), 334)
  assert.equal(listPaneMaxW(0), 480)
})

test('#6316 拖動夾值、放開存檔並拆監聽、別的 pointerId 不作用', () => {
  const store = storeOf()
  const drag = createListPaneDrag({ store })
  const el = fakeEl()
  drag.resize(1200)
  down(drag, el)
  assert.equal(el.captured, 1)
  drag.move({ pointerId: 2, clientX: 900 })
  assert.equal(drag.displayW(), 300)
  drag.move({ pointerId: 1, clientX: 900 })
  assert.equal(drag.displayW(), 480)
  assert.equal(store.m.has(LIST_PANE_W_KEY), false)
  drag.up({ pointerId: 2 })
  assert.equal(store.m.has(LIST_PANE_W_KEY), false)
  drag.up({ pointerId: 1 })
  assert.equal(store.m.get(LIST_PANE_W_KEY), '480')
  assert.equal((el.ls.get('lostpointercapture') ?? []).length, 0)
  assert.equal((el.ownerDocument.ls.get('keydown') ?? []).length, 0)
  drag.move({ pointerId: 1, clientX: 100 })
  assert.equal(drag.displayW(), 480)
})

test('#6316 取消（Esc／lostpointercapture／pointercancel）還原且不存檔、監聽不疊', () => {
  for (const how of ['esc', 'lost', 'cancel']) {
    const store = storeOf({ [LIST_PANE_W_KEY]: '320' })
    const drag = createListPaneDrag({ store })
    const el = fakeEl()
    drag.resize(1200)
    down(drag, el)
    drag.move({ pointerId: 1, clientX: 200 })
    assert.equal(drag.displayW(), 420, how)
    if (how === 'esc') el.ownerDocument.fire('keydown', { key: 'Escape' })
    else if (how === 'lost') el.fire('lostpointercapture', { pointerId: 1 })
    else drag.cancel({ pointerId: 1 })
    assert.equal(drag.displayW(), 320, how)
    assert.equal(store.m.get(LIST_PANE_W_KEY), '320', how)
    assert.equal((el.ls.get('lostpointercapture') ?? []).length, 0, how)
    assert.equal((el.ownerDocument.ls.get('keydown') ?? []).length, 0, how)
    down(drag, el)
    assert.equal((el.ls.get('lostpointercapture') ?? []).length, 1, how)
    drag.up({ pointerId: 1 })
  }
})

test('#6316 重開還原存值、壞存值回預設、雙擊與鍵盤還原微調', () => {
  assert.equal(createListPaneDrag({ store: storeOf({ [LIST_PANE_W_KEY]: '420' }) }).displayW(), 420)
  assert.equal(createListPaneDrag({ store: storeOf({ [LIST_PANE_W_KEY]: 'x' }) }).displayW(), 300)
  assert.equal(createListPaneDrag({ store: storeOf({ [LIST_PANE_W_KEY]: '' }) }).displayW(), 300)
  const store = storeOf({ [LIST_PANE_W_KEY]: '420' })
  const drag = createListPaneDrag({ store })
  drag.key({ key: 'ArrowRight', shiftKey: true, preventDefault() {} })
  assert.equal(store.m.get(LIST_PANE_W_KEY), '440')
  drag.key({ key: 'Home', preventDefault() {} })
  assert.equal(store.m.get(LIST_PANE_W_KEY), '300')
  drag.key({ key: 'ArrowLeft', preventDefault() {} })
  assert.equal(drag.displayW(), 295)
  drag.dblclick()
  assert.equal(drag.displayW(), 300)
})

test('#6316 視窗變窄重夾顯示寬、不改存值、放大回復；窄視窗開啟不吃掉存值', () => {
  const store = storeOf({ [LIST_PANE_W_KEY]: '480' })
  const drag = createListPaneDrag({ store })
  drag.resize(700)
  assert.equal(drag.displayW(), 334)
  assert.equal(drag.maxW(), 334)
  assert.deepEqual(drag.style(), { '--list-pane-w': '334px' })
  assert.equal(store.m.get(LIST_PANE_W_KEY), '480')
  drag.resize(1200)
  assert.equal(drag.displayW(), 480)
  assert.equal(drag.maxW(), 480)
})

test('#6316 無寬版能力不裝把手：style 不帶寬度、拖動與鍵盤不作用', () => {
  const store = storeOf()
  const drag = createListPaneDrag({ enabled: false, store })
  const el = fakeEl()
  assert.deepEqual(drag.style(), {})
  down(drag, el)
  drag.move({ pointerId: 1, clientX: 500 })
  drag.key({ key: 'ArrowRight', preventDefault() {} })
  drag.dblclick()
  assert.equal(drag.displayW(), 300)
  assert.equal(store.m.size, 0)
  assert.match(read('pages/list/list.html'), /v-if="listPaneDrag\.enabled/)
})

test('#6316 CSS 與範本：兩外觀共用 --list-pane-w、Vue 綁 style、把手在範本', () => {
  const shell = read('parts/style-shell.css')
  assert.match(shell, /\.shell\.merged > \.list-pane\{flex:none;width:var\(--list-pane-w,300px\)\}/)
  assert.match(shell, /\.list-pane-drag\{display:none;[^}]*cursor:col-resize/)
  assert.match(shell, /\.shell\.merged:not\(\.only-list\):not\(\.only-chat\):not\(\.narrow-frame\) > \.list-pane-drag\{display:block\}/)
  assert.match(shell, /\.list-pane-drag\{[^}]*width:0;margin:0 -4px/, '把手寬 0 加左右負 margin 抵掉 flex 多算的一個 gap，列表到對話間距維持一個 --sp-2')
  const half = Number(shell.match(/\.list-pane-drag\{[^}]*margin:0 -(\d+)px/)[1])
  assert.match(shell, /\.shell\{[^}]*gap:var\(--sp-2\)/)
  assert.equal(half * 2, Number(read('themes/base/kit.css').match(/--sp-2:(\d+)px/)[1]), '負 margin 兩邊加起來要等於 .shell 的 gap')
  const line = read('themes/line/line.css')
  assert.match(line, /\.shell\.merged > \.list-pane\{width:var\(--list-pane-w,300px\)\}/)
  assert.doesNotMatch(line, /clamp\(300px,calc\(100vw - 220px\),360px\)/)
  const html = read('pages/list/list.html')
  assert.match(html, /:style="shellStyle"/)
  assert.match(html, /class="list-pane-drag"[^>]*:aria-valuemax="listPaneDrag\.maxW\(\)"[^>]*:aria-valuenow="listPaneDrag\.displayW\(\)"/)
  const js = read('pages/list/list.js')
  assert.match(js, /createListPaneDrag\(\{ enabled: !caps\.touchKeyboard/)
  assert.match(js, /shellStyle = computed\(\(\) => Object\.assign\(\{\}, swipeStyle, listPaneDrag\.style\(\)\)\)/)
  assert.match(js, /new ResizeObserver\(\(\) => listPaneDrag\.resize\(el\.clientWidth\)\)\.observe\(el\)/, 'ResizeObserver 回呼要把 .shell 寬餵回重夾')
  const lib = read('lib/roster/list-pane-drag.mjs')
  assert.doesNotMatch(lib, /setProperty|installListPaneDrag/)
  assert.ok(LOCAL_KEYS.includes('asnListPaneW'))
})

test('#6316 窄視窗只點把手不拖：不存檔、存值不被夾值吃掉，放大回復', () => {
  const store = storeOf({ [LIST_PANE_W_KEY]: '480' })
  const drag = createListPaneDrag({ store })
  const el = fakeEl()
  drag.resize(700)
  assert.equal(drag.displayW(), 334)
  down(drag, el)
  drag.up({ pointerId: 1 })
  assert.equal(store.m.get(LIST_PANE_W_KEY), '480')
  drag.resize(1200)
  assert.equal(drag.displayW(), 480)
})

test('#6316 窄視窗拖動後取消：還原存值不是顯示寬，放大回復', () => {
  const store = storeOf({ [LIST_PANE_W_KEY]: '480' })
  const drag = createListPaneDrag({ store })
  const el = fakeEl()
  drag.resize(700)
  down(drag, el)
  drag.move({ pointerId: 1, clientX: 50 })
  el.ownerDocument.fire('keydown', { key: 'Escape' })
  assert.equal(store.m.get(LIST_PANE_W_KEY), '480')
  drag.resize(1200)
  assert.equal(drag.displayW(), 480)
})

test('#6316 lostpointercapture 只認自己的 pointerId，別的指標遺失不取消拖動', () => {
  const store = storeOf()
  const drag = createListPaneDrag({ store })
  const el = fakeEl()
  drag.resize(1200)
  down(drag, el)
  el.fire('lostpointercapture', { pointerId: 2 })
  drag.move({ pointerId: 1, clientX: 200 })
  assert.equal(drag.displayW(), 400)
  el.fire('lostpointercapture', { pointerId: 1 })
  assert.equal(drag.displayW(), 300)
  assert.equal(store.m.has(LIST_PANE_W_KEY), false)
})

test('#6316 能力表：網頁版與桌面裝把手、Android 不裝', () => {
  assert.equal(createListPaneDrag({ enabled: !capsWeb.touchKeyboard, store: storeOf() }).enabled, true)
  assert.equal(createListPaneDrag({ enabled: !capsDesktop.touchKeyboard, store: storeOf() }).enabled, true)
  assert.equal(createListPaneDrag({ enabled: !capsAndroid.touchKeyboard, store: storeOf() }).enabled, false)
})
