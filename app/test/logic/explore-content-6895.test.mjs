import test from 'node:test'
import assert from 'node:assert/strict'
import { EXPLORE_VERSION, isDay, isPublicHttps, publishProblems, readExplore } from '../../ui/lib/explore/explore-content.mjs'

const NOW = new Date(2026, 11, 24, 20, 0).getTime()
const news = (o = {}) => ({ key: 'n1', category: 'ai', lang: 'zh-Hant', start: '2026-12-20', title: '標題', summary: '摘要', points: ['重點'], source: '來源', source_lang: 'zh-Hant', source_date: '2026-12-20', url: 'https://news.test.tw/a', image: '', ...o })
const good = (o = {}) => ({ key: 'p1', category: 'food', lang: 'zh-Hant', start: '2026-12-20', title: '商品', shop: '店', price: 120, currency: 'TWD', affiliate: false, url: 'https://shop.test.tw/a', image: '/explore/img/p1.webp', ...o })
const ad = (o = {}) => ({ key: 'a1', lang: 'zh-Hant', start: '2026-12-20', end: '2026-12-31', title: '廣告標題', sub: '一行說明', cta: '去看看', shop: '店', url: 'https://ad.test.tw/a', image: '', ...o })
const doc = (o = {}) => ({ version: EXPLORE_VERSION, rev: 3, published_at: '2026-12-24T00:00:00Z', news_categories: [{ key: 'ai', label: 'AI 工具', sub: '各家更新' }], product_categories: [{ key: 'food', label: '食品' }], news: [news()], products: [good()], ads: [ad()], ...o })
const read = (d, o = {}) => readExplore(JSON.stringify(d), { now: NOW, ...o })

test('沒有毛病的內容檔可以發佈', () => assert.deepEqual(publishProblems(doc()), []))

const BLOCKED = [
  ['少了標題', { news: [news({ title: '' })] }, /少了 title/],
  ['少了店名', { products: [good({ shop: undefined })] }, /少了 shop/],
  ['沒寫有沒有分潤', { products: [good({ affiliate: undefined })] }, /affiliate/],
  ['日期不是真的', { news: [news({ start: '2026-02-30' })] }, /start 不是真的日期/],
  ['原文日期不是真的', { news: [news({ source_date: '去年' })] }, /source_date/],
  ['結束早於開始', { ads: [ad({ end: '2026-12-01' })] }, /結束日早於開始日/],
  ['網址不是 https', { products: [good({ url: 'http://shop.test.tw/a' })] }, /只收 https/],
  ['網址帶帳號', { products: [good({ url: 'https://a:b@shop.test.tw/' })] }, /只收 https/],
  ['分類不在清單', { news: [news({ category: 'x' })] }, /不在清單裡/],
  ['key 重複', { news: [news(), news()] }, /key 跟別筆重複/],
  ['不同種類用同一個 key', { news: [news({ key: 'same' })], products: [good({ key: 'same' })] }, /products 第 1 筆（same）：key 跟別筆重複/],
  ['同一天兩則廣告', { ads: [ad(), ad({ key: 'a2', start: '2026-12-31', end: '2027-01-05' })] }, /有同一天/],
  ['有範例', { products: [good({ sample: true })] }, /範例/],
  ['重點太多', { news: [news({ points: ['1', '2', '3', '4', '5', '6'] })] }, /points/],
  ['圖不是我們的路徑', { news: [news({ image: 'https://x.test.tw/a.png' })] }, /image/],
  ['版本不對', { version: 99 }, /version/],
  ['沒有編號', { rev: 0 }, /rev/],
]
for (const [name, patch, why] of BLOCKED) {
  test(`發佈會擋：${name}`, () => assert.match(publishProblems(doc(patch)).join('\n'), why))
}

test('整份太大就擋，並說現在多大；中文照位元組算，不是照字數', () => {
  const many = n => doc({ news: Array.from({ length: n }, (_, i) => news({ key: `n${i}`, summary: '說'.repeat(160), points: Array(5).fill('點'.repeat(160)) })) })
  assert.deepEqual(publishProblems(many(60)), [])
  const big = many(120)
  assert.ok(JSON.stringify(big).length < 256 * 1024, '照字數算還沒超過')
  assert.match(publishProblems(big).join('\n'), /^整份 \d+ KB，超過 256 KB，要先下架一些$/)
})

test('不同天、或給不同平台的兩則廣告可以一起排', () => {
  assert.deepEqual(publishProblems(doc({ ads: [ad(), ad({ key: 'a2', start: '2027-01-01', end: '2027-01-05' })] })), [])
  assert.deepEqual(publishProblems(doc({ ads: [ad({ platforms: ['phone'] }), ad({ key: 'a2', platforms: ['web'] })] })), [])
})

test('一筆壞掉，其他照看得到，並說明丟了哪一筆', () => {
  const r = read(doc({ news: [news({ key: 'bad', url: 'http://x' }), news()] }))
  assert.equal(r.ok, true)
  assert.deepEqual(r.news.map(x => x.key), ['n1'])
  assert.match(r.dropped.join(), /bad/)
})

test('過期、還沒開始、這個平台不給看的，不會出現；當天算在內', () => {
  const list = [news({ key: 'old', end: '2026-12-23' }), news({ key: 'soon', start: '2026-12-25' }), news({ key: 'phone', platforms: ['phone'] }), news({ key: 'today', start: '2026-12-24', end: '2026-12-24' })]
  assert.deepEqual(read(doc({ news: list })).news.map(x => x.key), ['today'])
  assert.deepEqual(read(doc({ news: list }), { platform: 'phone' }).news.map(x => x.key), ['today', 'phone'])
})

test('範例平常不出現，只有試看時看得到', () => {
  const d = doc({ products: [good({ sample: true })] })
  assert.equal(read(d).products.length, 0)
  assert.equal(read(d).productCats.length, 0, '沒有商品的品類不出現')
  assert.equal(read(d, { samples: true }).products.length, 1)
})

test('新的在前，同一天照檔案順序', () => {
  const r = read(doc({ news: [news({ key: 'a', start: '2026-12-01' }), news({ key: 'b' }), news({ key: 'c' })] }))
  assert.deepEqual(r.news.map(x => x.key), ['b', 'c', 'a'])
})

test('整份讀不懂時說得出原因', () => {
  assert.match(readExplore('<html>').why, /不是 JSON/)
  assert.match(readExplore('[]').why, /不是一份內容檔/)
})

test('日期和網址的判斷', () => {
  assert.equal(isDay('2028-02-29'), true)
  assert.equal(isDay('2026-02-29'), false)
  assert.equal(isPublicHttps('https://localhost/'), false)
  assert.equal(isPublicHttps('https://1.2.3.4/'), false)
  assert.equal(isPublicHttps('javascript:alert(1)'), false)
})
