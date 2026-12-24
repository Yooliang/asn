import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { EXPLORE_ALL } from '../../ui/lib/explore/explore-view.mjs'
import { AsnExplorePage } from '../../ui/parts/explore-page.mjs'

const NOW = new Date(2026, 11, 24, 12, 0).getTime()
const news = (key, o = {}) => ({ key, category: 'ai', title: `標題 ${key}`, summary: '摘要', points: [], source: '甲報', source_date: '2026-12-24', url: `https://news.test.tw/${key}`, image: '', ...o })
const good = (key, o = {}) => ({ key, category: 'food', title: `商品 ${key}`, shop: '小店', price: 10, currency: 'TWD', affiliate: false, url: `https://shop.test.tw/${key}`, image: '', ...o })
const FOOD = { key: 'food', label: '食品', sub: '' }, LIFE = { key: 'life', label: '生活', sub: '' }
const dataOf = (o = {}) => ({ ad: null, news: ['n1', 'n2', 'n3', 'n4', 'n5'].map(k => news(k)), products: [good('p1', { affiliate: true }), good('p2', { category: 'life' })], newsCats: [{ key: 'ai', label: 'AI', sub: '' }, { key: 'learn', label: '教學', sub: '' }], productCats: [FOOD, LIFE], ...o })
function open(data, o = {}) {
  const box = { sent: [] }
  const m = mountComponent({
    components: { AsnExplorePage },
    setup() {
      box.p = globalThis.Vue.reactive({ st: { data, busy: false, failed: false }, cat: EXPLORE_ALL, wide: true, allGoods: false, srcOf: () => '', clock: () => box.now ?? NOW, ...o })
      return { p: box.p, goods: on => box.sent.push(on) }
    },
    template: '<asn-explore-page v-bind="p" @goods="goods"></asn-explore-page>',
  })
  const set = async patch => { Object.assign(box.p, patch); for (let i = 0; i < 3; i++) await m.nextTick() }
  return { m, box, set, feed: d => set({ st: { data: d, busy: false, failed: false } }), rows: () => m.findAll('.is-row').length, goods: () => m.findAll('.xp-good').map(e => e.dataset.key), press: (text, sel) => m.trigger(m.findByText(text, sel), 'click') }
}

test('剛好排得下就沒有「再看」；多一則才有', () => {
  for (const [n, more] of [[4, false], [5, true]]) {
    const x = open(dataOf({ news: dataOf().news.slice(0, n) }))
    assert.deepEqual([x.rows(), Boolean(x.m.find('.xp-more'))], [3, more])
    x.m.unmount()
  }
})

test('換分類：收回成幾則、捲回最上面', async () => {
  const x = open(dataOf()), tops = []
  x.m.find('.xp').scrollTo = o => tops.push(o.top)
  await x.press('再看')
  assert.equal(x.rows(), 4)
  await x.set({ cat: 'learn' }); await x.set({ cat: 'ai' })
  assert.deepEqual([x.rows(), tops], [3, [0, 0]])
  x.m.unmount()
})

test('進全部商品從最上面看，回來停在原本的位置；上次選的品類不留著', async () => {
  const x = open(dataOf()), el = x.m.find('.xp')
  el.scrollTop = 420
  await x.set({ allGoods: true })
  assert.equal(el.scrollTop, 0)
  await x.press('生活', '.xp-gcat')
  assert.deepEqual(x.goods(), ['p2'])
  el.scrollTop = 99
  await x.set({ allGoods: false })
  assert.equal(el.scrollTop, 420)
  await x.set({ allGoods: true })
  assert.deepEqual(x.goods(), ['p1', 'p2'])
  x.m.unmount()
})

test('全部商品：同一個品類再按一次回到全部；小字說明跟著眼前的商品', async () => {
  const x = open(dataOf(), { allGoods: true }), note = () => x.m.find('.xp-note').textContent
  assert.match(note(), /可能會拿到分潤/)
  await x.press('生活', '.xp-gcat')
  assert.doesNotMatch(note(), /分潤/)
  await x.press('生活', '.xp-gcat')
  assert.deepEqual(x.goods(), ['p1', 'p2'])
  x.m.unmount()
})

test('換到新內容：選的品類還在就留著，不在就回全部', async () => {
  for (const allGoods of [false, true]) {
    const x = open(dataOf(), { allGoods })
    await x.press('生活', '.xp-gcat')
    await x.feed(dataOf({ products: [good('p1'), good('p9', { category: 'life' })] }))
    assert.deepEqual(x.goods(), ['p9'])
    await x.feed(dataOf({ products: [good('p1')], productCats: [FOOD, { ...LIFE, key: 'course', label: '課程' }] }))
    assert.deepEqual(x.goods(), ['p1'])
    x.m.unmount()
  }
})

test('正在看全部商品時商品全部下架：退回探索；還有商品、或沒在看就不動', async () => {
  const x = open(dataOf())
  await x.feed(dataOf({ products: [], productCats: [] }))
  assert.deepEqual(x.box.sent, [])
  await x.feed(dataOf()); await x.set({ allGoods: true })
  await x.feed(dataOf({ products: [good('p1')] }))
  assert.deepEqual(x.box.sent, [])
  await x.feed(dataOf({ products: [], productCats: [] }))
  assert.deepEqual(x.box.sent, [false])
  x.m.unmount()
})

test('隔天換到新內容時，日期也跟著換', async () => {
  const x = open(dataOf()), meta = () => x.m.find('.is-lead .xp-meta').textContent
  assert.equal(meta(), 'AI・甲報・今天')
  x.box.now = NOW + 86400000
  await x.feed(dataOf())
  assert.equal(meta(), 'AI・甲報・昨天')
  x.m.unmount()
})

test('自己的消息展開之後才看得到原文連結', async () => {
  const x = open(dataOf({ news: [news('own', { url: 'https://myasn.app/a', points: ['重點'] })] }))
  assertNoEl(x.m, '.xp-src')
  await x.m.trigger(x.m.find('.xp-news-main'), 'click')
  assert.ok(x.m.find('.xp-src'))
  x.m.unmount()
})
