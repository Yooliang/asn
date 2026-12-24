import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { EXPLORE_VERSION, readExplore } from '../../ui/lib/explore/explore-content.mjs'
import { exploreDay, isOwnSource, priceText } from '../../ui/lib/explore/explore-view.mjs'
import { AsnExploreCats, AsnExplorePage } from '../../ui/parts/explore-page.mjs'

const NOW = Date.now(), D = new Date(NOW)
const today = [D.getFullYear(), String(D.getMonth() + 1).padStart(2, '0'), String(D.getDate()).padStart(2, '0')].join('-')
const news = (key, o = {}) => ({ key, category: 'ai', lang: 'zh-Hant', start: today, title: `標題 ${key}`, summary: '摘要', points: [], source: '來源', source_lang: 'zh-Hant', source_date: today, url: `https://news.test.tw/${key}`, image: '', ...o })
const good = (key, o = {}) => ({ key, category: 'food', lang: 'zh-Hant', start: today, title: `商品 ${key}`, shop: '小店', price: 1200, currency: 'TWD', affiliate: false, url: `https://shop.test.tw/${key}`, image: '', ...o })
const AD = { key: 'ad', lang: 'zh-Hant', start: today, title: '廣告標題', sub: '說明', cta: '去看看', shop: '咖啡店', url: 'https://ad.test.tw/', image: '/explore/img/ad.png' }
const DOC = {
  version: EXPLORE_VERSION, rev: 1, published_at: '2026-12-24T00:00:00Z',
  news_categories: [{ key: 'ai', label: 'AI 工具' }, { key: 'learn', label: '教學' }], product_categories: [{ key: 'food', label: '食品' }, { key: 'life', label: '生活' }],
  news: [news('n1', { points: ['重點一', '重點二'] }), news('n2'), news('n3', { category: 'learn' }), news('own', { url: 'https://myasn.app/a' }), ...['n5', 'n6', 'n7', 'n8'].map(k => news(k))],
  products: [good('p1', { affiliate: true }), good('p2', { category: 'life' }), good('p3'), good('p4'), good('p5')], ads: [AD],
}
const dataOf = (patch = {}) => readExplore(JSON.stringify({ ...DOC, ...patch }), { now: NOW })
const mount = (st, props = {}) => mountComponent(AsnExplorePage, { st: { data: null, busy: false, failed: false, ...st }, srcOf: p => (p ? `data:${p}` : ''), wide: true, ...props })
const count = (m, sel) => m.findAll(sel).length

test('有廣告時一定標「廣告」，去看看只開一次那一則的網址', async () => {
  const m = mount({ data: dataOf() })
  assert.equal(m.find('.xp-ad-tag').textContent, '廣告')
  await m.trigger(m.find('.xp-ad-go'), 'click')
  assert.deepEqual(m.emitted('open'), [[AD.url]])
  m.unmount()
})

test('沒有廣告整塊收起；圖讀不到只收圖，字和按鈕照常', () => {
  const none = mount({ data: dataOf({ ads: [] }) }); assertNoEl(none, '.xp-ad'); none.unmount()
  const m = mount({ data: dataOf() }, { srcOf: () => '' })
  assertNoEl(m, '.xp-ad .xp-pic')
  assert.ok(m.find('.xp-ad-go'))
  m.unmount()
})

test('有重點的就地展開再收起；沒有重點的直接開原文', async () => {
  const m = mount({ data: dataOf() })
  const lead = m.find('.is-lead .xp-news-main')
  await m.trigger(lead, 'click'); assert.equal(count(m, '.xp-points li'), 2)
  assert.equal(m.emitted('open').length, 0)
  await m.trigger(lead, 'click'); assert.equal(count(m, '.xp-points li'), 0)
  await m.trigger(m.find('[data-key="n2"] .xp-news-main'), 'click')
  assert.deepEqual(m.emitted('open'), [['https://news.test.tw/n2']])
  m.unmount()
})

test('外部消息都有來源和看原文，自己的不放', async () => {
  const m = mount({ data: dataOf() }, { wide: false })
  for (const el of m.findAll('.xp-news')) {
    const own = el.dataset.key === 'own'
    assert.equal(Boolean(el.querySelector('.xp-src')), !own, el.dataset.key)
    assert.ok(el.querySelector('.xp-meta').textContent.includes('來源'))
  }
  await m.trigger(m.find('[data-key="n1"] .xp-src'), 'click')
  assert.deepEqual(m.emitted('open'), [['https://news.test.tw/n1']])
  m.unmount()
})

test('手機大卡加 5 則、電腦加 3 則，按再看全部展開', async () => {
  for (const [wide, rows] of [[false, 5], [true, 3]]) {
    const m = mount({ data: dataOf() }, { wide })
    assert.equal(count(m, '.is-row'), rows)
    await m.trigger(m.find('.xp-more button'), 'click')
    assert.equal(count(m, '.is-row'), 7)
    assertNoEl(m, '.xp-more')
    m.unmount()
  }
})

test('選了一類：只剩那一類的消息，商品不出現；沒有內容有說明', () => {
  const m = mount({ data: dataOf() }, { cat: 'learn' })
  assert.deepEqual(m.findAll('.xp-news').map(e => e.dataset.key), ['n3'])
  assertNoEl(m, '.xp-goods'); m.unmount()
  const none = mount({ data: dataOf({ news: [news('n1')] }) }, { cat: 'learn' })
  assert.match(none.find('.k-empty').textContent, /還沒有消息/); none.unmount()
})

test('分類鈕只在手機出現，按了送出代號', async () => {
  const wide = mount({ data: dataOf() }); assertNoEl(wide, '.xp-chips'); wide.unmount()
  const m = mount({ data: dataOf() }, { wide: false })
  assert.deepEqual(m.findAll('.xp-chip').map(e => e.textContent), ['全部', 'AI 工具', '教學'])
  await m.trigger(m.findByText('教學'), 'click')
  assert.deepEqual(m.emitted('pick'), [['learn']])
  m.unmount()
})

test('商品最多 4 個；按品類只剩那一類，再按回全部；點了開那一個', async () => {
  const m = mount({ data: dataOf() })
  assert.equal(count(m, '.xp-good'), 4)
  keep.unmount()
  await m.trigger(m.findByText('生活', '.xp-gcat'), 'click')
  assert.deepEqual(m.findAll('.xp-good').map(e => e.dataset.key), ['p2'])
  await m.trigger(m.findByText('生活', '.xp-gcat'), 'click')
  assert.equal(count(m, '.xp-good'), 4)
  keep.unmount()
  await m.trigger(m.find('[data-key="p3"]'), 'click')
  assert.deepEqual(m.emitted('open'), [['https://shop.test.tw/p3']])
  m.unmount()
})

test('有分潤的每張都標，小字說明跟著有沒有分潤換；沒有商品整塊收起', () => {
  const m = mount({ data: dataOf() })
  assert.ok(m.find('[data-key="p1"]').textContent.includes('有分潤'))
  assert.ok(!m.find('[data-key="p2"]').textContent.includes('有分潤'))
  assert.match(m.find('.xp-note').textContent, /分潤/); m.unmount()
  const plain = mount({ data: dataOf({ products: [good('p1')] }) })
  assert.doesNotMatch(plain.find('.xp-note').textContent, /分潤/); plain.unmount()
  const none = mount({ data: dataOf({ products: [] }) }); assertNoEl(none, '.xp-goods'); assertNoEl(none, '.xp-note'); none.unmount()
})

test('畫面和無障礙文字都沒有「商城」', () => {
  for (const wide of [true, false]) { const m = mount({ data: dataOf() }, { wide }); assert.ok(!m.container.innerHTML.includes('商城')); m.unmount() }
})

test('讀取中、讀不到、連不上但有上一次的，各有說明；重試會送出', async () => {
  const busy = mount({ busy: true }); assert.ok(busy.find('.k-busy')); busy.unmount()
  const bad = mount({ failed: true })
  assert.match(bad.find('.k-unreadable').textContent, /讀不到/)
  await bad.trigger(bad.findByText('重試'), 'click'); assert.equal(bad.emitted('retry').length, 1); bad.unmount()
  const kept = mount({ data: dataOf(), failed: true })
  assert.match(kept.find('.k-unreadable').textContent, /上一次/)
  assert.ok(kept.find('.xp-news')); kept.unmount()
})

test('左邊分類清單：選中的那一列標出來', async () => {
  const m = mountComponent(AsnExploreCats, { cats: [{ key: 'all', label: '全部', sub: '一起看', icon: 'tiles' }, { key: 'ai', label: 'AI 工具', sub: '', icon: 'news' }], cat: 'ai' })
  assert.deepEqual(m.findAll('.xp-cat').map(e => e.getAttribute('aria-pressed')), ['false', 'true'])
  await m.trigger(m.findByText('全部'), 'click'); assert.deepEqual(m.emitted('pick'), [['all']])
  m.unmount()
})

test('日期、價格、自己的網址', () => {
  const at = new Date(2026, 11, 24, 9).getTime()
  assert.deepEqual(['2026-12-24', '2026-12-23', '2026-12-21', '2026-12-01', '2025-12-01', ''].map(d => exploreDay(d, at)), ['今天', '昨天', '週一', '12月1日', '2025年12月1日', ''])
  assert.equal(priceText(1200, 'TWD'), 'NT$ 1,200')
  assert.equal(isOwnSource('https://myasn.app/a'), true)
  assert.equal(isOwnSource('https://myasn.app.evil.test/'), false)
})

test('全部商品：從探索進去，列出每一個，按品類只剩那一類，返回送得出去', async () => {
  for (const wide of [true, false]) { const m = mount({ data: dataOf() }, { wide }); await m.trigger(m.find('.xp-goods-all'), 'click'); assert.deepEqual(m.emitted('goods'), [[true]]); m.unmount() }
  const m = mount({ data: dataOf() }, { allGoods: true })
  assert.match(m.find('.xp-back-t').textContent, /全部商品/)
  assert.equal(count(m, '.xp-good'), 5)
  assertNoEl(m, '.xp-news')
  await m.trigger(m.findByText('食品', '.xp-gcat'), 'click'); assert.equal(count(m, '.xp-good'), 4)
  await m.trigger(m.findByText('返回'), 'click'); assert.deepEqual(m.emitted('goods'), [[false]])
  m.unmount()
})

test('全部商品：正在看的品類賣完了，改列出全部，不留空白', async () => {
  const keep = mount({ data: dataOf() })
  const st = globalThis.Vue.reactive({ data: dataOf(), busy: false, failed: false })
  const m = mountComponent(AsnExplorePage, { st, srcOf: () => '', wide: true, allGoods: true })
  await m.trigger(m.findByText('生活', '.xp-gcat'), 'click'); assert.equal(count(m, '.xp-good'), 1)
  st.data = dataOf({ products: DOC.products.filter(p => p.category !== 'life') })
  await globalThis.Vue.nextTick(); await globalThis.Vue.nextTick()
  assert.equal(count(m, '.xp-good'), 4)
  keep.unmount()
  m.unmount()
})

test('沒有商品時進不去；手機的頁首在外面，頁內不再放一次標題', () => {
  const none = mount({ data: dataOf({ products: [] }) }); assertNoEl(none, '.xp-goods-all'); none.unmount()
  const phone = mount({ data: dataOf() }, { allGoods: true, wide: false, headOutside: true }); assertNoEl(phone, '.xp-back'); phone.unmount()
})
