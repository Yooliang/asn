import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { EXPLORE_PREVIEW_KEY, EXPLORE_TAB } from '../../ui/lib/explore/explore-flag.mjs'
import { EXPLORE_LOOK_MS, EXPLORE_STAY_MS } from '../../ui/lib/explore/explore-store.mjs'
import { EXPLORE_ALL } from '../../ui/lib/explore/explore-view.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const had = ['Vue', 'localStorage', 'document', 'setInterval'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)])
const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true })
globalThis.Vue = probe.Vue
const { useExplore } = await import('../../ui/pages/list/use-explore.mjs')
const { reactive, ref, nextTick, effectScope } = probe.Vue

const store = new Map(), page = { visibilityState: 'visible' }
const ticks = []
let calls = [], text = '', linkFails = false, scope = null
const DOC = cats => JSON.stringify({ version: 1, rev: 1, published_at: '2026-12-24T00:00:00Z', news_categories: cats.map(key => ({ key, label: key })), product_categories: [], news: [], products: [], ads: [] })
beforeEach(() => {
  store.clear(); store.set(EXPLORE_PREVIEW_KEY, '1')
  put('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) })
  put('setInterval', (fn, ms) => { ticks.push({ fn, ms }); return 0 }); ticks.length = 0
  put('document', page); page.visibilityState = 'visible'
  calls = []; text = DOC(['ai', 'learn']); linkFails = false
  setHost(makeHost({ core: { invoke: async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'open_link' && linkFails) throw new Error('打不開'); return cmd === 'explore_fetch' ? { same: false, etag: '', text } : 'data:x' } } }))
})
after(() => { scope?.stop(); setHost(originalHost); probe.unmount(); for (const [k, d] of had) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k] } })

const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(ok => setImmediate(ok)); await nextTick() } }
const nav = { nav: { sheet: '' }, push() {}, gate: { busy: () => false, whenSettled: async () => {}, done() {} } }
async function rig({ top = 'partners', only = '', mode = 'merged', tabs = ['a', 'b'], active = 'a', nav: sheetNav = nav } = {}) {
  scope?.stop(); scope = effectScope()
  const ui = reactive({ tabs: [...tabs], active, mode, pinnedChat: [] }), topShown = ref(top), paneOnly = ref(only), did = []
  const patch = p => { Object.assign(ui, p) }
  const x = scope.run(() => reactive(useExplore({ ui, applyChatTabClose: patch, activateTab: id => { did.push(`切到 ${id}`); ui.active = id }, topShown, paneOnly, goTop: k => did.push(`大分頁 ${k}`), backToList: () => did.push('回列表'), sheetNav })))
  await settle()
  return { ui, topShown, paneOnly, did, x, fetches: () => calls.filter(c => c[0] === 'explore_fetch').length }
}

test('開關關著：什麼都不做，也不上網', async () => {
  store.clear()
  const r = await rig({ top: 'explore' })
  assert.deepEqual([r.x.on, r.ui.tabs, r.fetches()], [false, ['a', 'b'], 0])
})

test('還沒點探索就不上網；點了才抓，並在右邊打開探索那一頁', async () => {
  const r = await rig()
  assert.deepEqual([r.x.on, r.x.beside, r.fetches(), r.ui.active], [true, true, 0, 'a'])
  r.topShown.value = 'explore'; await settle()
  assert.deepEqual([r.fetches(), r.ui.active, r.ui.tabs.includes(EXPLORE_TAB)], [1, EXPLORE_TAB, true])
  assert.deepEqual(r.x.cats.map(c => c.key), [EXPLORE_ALL, 'ai', 'learn'])
})

test('探索那一頁已經開著：選分類就換分類並切回去，不多開一個；已經在看就不再切', async () => {
  const r = await rig({ top: 'explore' })
  assert.deepEqual([r.ui.tabs, r.did], [['a', 'b', EXPLORE_TAB], []])
  r.ui.active = 'a'; r.x.failText = '舊的錯誤'
  r.x.pick('ai')
  assert.deepEqual([r.x.cat, r.x.failText, r.ui.active, r.did], ['ai', '', EXPLORE_TAB, [`切到 ${EXPLORE_TAB}`]])
  r.x.pick('learn')
  assert.deepEqual([r.x.cat, r.did.length, r.ui.tabs], ['learn', 1, ['a', 'b', EXPLORE_TAB]])
})

test('對話開在另外的視窗、或是窄版：抓內容，但不在右邊開探索', async () => {
  for (const o of [{ mode: 'split' }, { only: 'list' }]) {
    const r = await rig({ top: 'explore', ...o })
    r.x.pick('ai')
    assert.deepEqual([r.x.beside, r.x.cat, r.ui.tabs, r.ui.active], [false, 'ai', ['a', 'b'], 'a'], JSON.stringify(o))
    assert.equal(r.fetches(), 1)
    calls = []
  }
})

test('視窗縮窄時正在看探索：收掉右邊那一頁，改成大分頁的探索', async () => {
  const at = o => rig({ top: 'explore', tabs: ['a', EXPLORE_TAB], active: EXPLORE_TAB, ...o })
  const r = await at()
  r.paneOnly.value = 'chat'; await settle()
  assert.deepEqual([r.ui.tabs, r.did], [['a'], ['大分頁 explore', '回列表']])
  const list = await at()
  list.paneOnly.value = 'list'; await settle()
  assert.deepEqual([list.ui.tabs, list.did], [['a'], ['大分頁 explore']])
})

test('視窗縮窄時看的是對話：只收掉探索那一頁，不把人帶走', async () => {
  const r = await rig({ top: 'explore', tabs: ['a'] })
  r.ui.active = 'a'; r.paneOnly.value = 'chat'; await settle()
  assert.deepEqual([r.ui.tabs, r.ui.active, r.did], [['a'], 'a', []])
})

test('連結打得開就用瀏覽器開；打不開寫在畫面上，下一次按先清掉', async () => {
  const r = await rig({ top: 'explore' })
  linkFails = true
  await r.x.open('https://a.test.tw/')
  assert.ok(r.x.failText)
  linkFails = false
  const going = r.x.open('https://b.test.tw/')
  assert.equal(r.x.failText, '')
  await going
  assert.deepEqual(calls.filter(c => c[0] === 'open_link').map(c => c[1].url), ['https://a.test.tw/', 'https://b.test.tw/'])
})

test('新的內容沒有原本選的分類時回到全部；有就留著', async () => {
  const r = await rig({ top: 'explore' })
  r.x.pick('learn')
  await r.x.retry(); await settle()
  assert.deepEqual([r.x.cat, r.fetches()], ['learn', 2])
  text = DOC(['ai'])
  await r.x.retry(); await settle()
  assert.equal(r.x.cat, EXPLORE_ALL)
})

test('離開探索：右邊那一頁收掉，回到原本的對話；窄版沒有那一頁，不動分頁', async () => {
  const r = await rig({ active: 'b' })
  r.topShown.value = 'explore'; await settle()
  assert.equal(r.ui.active, EXPLORE_TAB)
  r.topShown.value = 'partners'; await settle()
  assert.deepEqual([r.ui.tabs, r.ui.active], [['a', 'b'], 'b'])
  const split = await rig({ top: 'explore', mode: 'split', tabs: ['a', EXPLORE_TAB] })
  split.topShown.value = 'partners'; await settle()
  assert.deepEqual(split.ui.tabs, ['a', EXPLORE_TAB])
})

test('全部商品：打開、選分類、離開探索都會收起；打開時清掉舊的錯誤', async () => {
  const r = await rig({ top: 'explore' })
  assert.equal(r.x.goods.open, false)
  r.x.failText = '舊的錯誤'; r.x.showGoods(true)
  assert.deepEqual([r.x.goods.open, r.x.failText], [true, ''])
  r.x.pick('ai')
  assert.equal(r.x.goods.open, false)
  r.x.showGoods(true); r.topShown.value = 'chats'; await settle()
  assert.equal(r.x.goods.open, false)
})

test('窄版打開全部商品要記一筆返回，按返回只收這一頁', async () => {
  const pushed = []
  const r = await rig({ top: 'explore', only: 'list', nav: { nav: reactive({ sheet: '' }), push: n => pushed.push(n), gate: { busy: () => false, whenSettled: async () => {}, done() {} } } })
  r.x.showGoods(true); await settle()
  assert.deepEqual(pushed, ['explore-goods'])
})

test('停在探索頁才定時看一次；離開、或視窗沒在看就不動', async () => {
  const r = await rig({ top: 'explore' }), real = Date.now
  try {
    let at = real()
    Date.now = () => at
    const { fn, ms } = ticks.at(-1), later = async () => { at += EXPLORE_STAY_MS + 1000; fn(); await settle() }
    assert.equal(ms, EXPLORE_LOOK_MS)
    page.visibilityState = 'hidden'; await later(); assert.equal(r.fetches(), 1)
    page.visibilityState = 'visible'; r.topShown.value = 'chats'; await settle(); await later(); assert.equal(r.fetches(), 1)
    r.topShown.value = 'explore'; await settle(); assert.equal(r.fetches(), 2)
    await later(); assert.equal(r.fetches(), 3)
  } finally { Date.now = real }
})

test('換到新內容時，之前讀不到的圖再試一次', async () => {
  const r = await rig({ top: 'explore' }), asked = () => calls.filter(c => c[0] === 'explore_image').length
  r.x.srcOf('/explore/img/a.webp'); r.x.broken('/explore/img/a.webp'); await settle()
  r.x.srcOf('/explore/img/a.webp'); await settle()
  assert.equal(asked(), 1)
  await r.x.retry(); await settle()
  r.x.srcOf('/explore/img/a.webp'); await settle()
  assert.deepEqual([asked(), r.x.srcOf('/explore/img/a.webp')], [2, 'data:x'])
})
