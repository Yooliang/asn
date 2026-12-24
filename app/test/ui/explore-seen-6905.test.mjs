import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { EXPLORE_VERSION, localDay, readExplore } from '../../ui/lib/explore/explore-content.mjs'
import { AsnExplorePage } from '../../ui/parts/explore-page.mjs'

const today = localDay()
const base = key => ({ key, lang: 'zh-Hant', start: today, title: `標題 ${key}`, image: '', url: `https://a.test.tw/${key}` })
const news = key => ({ ...base(key), category: 'ai', summary: '摘要', points: [], source: '來源', source_lang: 'zh-Hant', source_date: today })
const DOC = {
  version: EXPLORE_VERSION, rev: 1, published_at: '2026-12-24T00:00:00Z',
  news_categories: [{ key: 'ai', label: 'AI 工具' }], product_categories: [{ key: 'food', label: '食品' }],
  news: ['n1', 'n2', 'n3', 'n4', 'n5'].map(news),
  products: [{ ...base('p1'), category: 'food', shop: '小店', price: 10, currency: 'TWD', affiliate: false }],
  ads: [{ ...base('ad'), sub: '說明', cta: '去看看', shop: '咖啡店' }],
}

function withObserver(run) {
  const kept = globalThis.IntersectionObserver
  const all = []
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; this.els = new Set(); this.off = false; all.push(this) }
    observe(el) { this.els.add(el) }
    unobserve(el) { this.els.delete(el) }
    disconnect() { this.off = true; this.els.clear() }
  }
  const move = (key, ratio) => {
    const io = all.at(-1), target = [...io.els].find(e => e.dataset.key === key)
    io.cb([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }])
  }
  return Promise.resolve(run({ all, move, keys: () => [...all.at(-1).els].map(e => e.dataset.key) })).finally(() => { globalThis.IntersectionObserver = kept })
}
const mount = (props = {}) => mountComponent(AsnExplorePage, { st: { data: readExplore(JSON.stringify(DOC)), busy: false, failed: false }, srcOf: () => '', wide: true, ...props })

test('廣告、消息、商品真的露出一半以上才回報，露一點點不算', () => withObserver(({ move, keys }) => {
  const m = mount()
  assert.deepEqual(keys().sort(), ['ad', 'n1', 'n2', 'n3', 'n4', 'p1'])
  move('n2', 0.2); assert.equal(m.emitted('seen').length, 0)
  move('n2', 0.6); move('n2', 0.9); move('ad', 1); move('p1', 0.5)
  assert.deepEqual(m.emitted('seen'), [['n2'], ['ad'], ['p1']])
  move('n2', 0); move('n2', 1)
  assert.equal(m.emitted('seen').length, 4)
  m.unmount()
}))

test('按「更多」多出來的也看得到；離開頁面就停', () => withObserver(async ({ all, keys }) => {
  const m = mount()
  assert.ok(!keys().includes('n5'))
  await m.trigger(m.find('.xp-more button'), 'click')
  assert.ok(keys().includes('n5'))
  m.unmount()
  assert.equal(all.at(-1).off, true)
}))

test('點廣告、消息、商品都帶那一則的編號，網址照開；展開重點不算點', () => withObserver(async () => {
  const m = mount()
  await m.trigger(m.find('.xp-ad-go'), 'click')
  await m.trigger(m.find('[data-key="n1"] .xp-src'), 'click')
  await m.trigger(m.find('[data-key="n3"] .xp-news-main'), 'click')
  await m.trigger(m.find('[data-key="p1"]'), 'click')
  assert.deepEqual(m.emitted('hit'), [['ad'], ['n1'], ['n3'], ['p1']])
  assert.deepEqual(m.emitted('open').map(a => a[0]), ['ad', 'n1', 'n3', 'p1'].map(k => `https://a.test.tw/${k}`))
  m.unmount()
}))

test('「全部商品」裡看到和點到的也算', () => withObserver(async ({ move, keys }) => {
  const m = mount({ allGoods: true })
  assert.deepEqual(keys(), ['p1'])
  move('p1', 1); await m.trigger(m.find('[data-key="p1"]'), 'click')
  assert.deepEqual([m.emitted('seen'), m.emitted('hit')], [[['p1']], [['p1']]])
  m.unmount()
}))

test('沒有這個功能的舊瀏覽器：畫面照常，只是不數', () => {
  const kept = globalThis.IntersectionObserver
  delete globalThis.IntersectionObserver
  try { const m = mount(); assert.ok(m.find('.xp-news')); m.unmount() } finally { if (kept) globalThis.IntersectionObserver = kept }
})
