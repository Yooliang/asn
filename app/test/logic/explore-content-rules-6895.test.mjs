import test from 'node:test'
import assert from 'node:assert/strict'
import { EXPLORE_VERSION, isDay, isPublicHttps, itemProblems, publishProblems, readExplore, textBytes } from '../../ui/lib/explore/explore-content.mjs'

const NOW = new Date(2026, 11, 24, 20, 0).getTime()
const news = (o = {}) => ({ key: 'n1', category: 'ai', lang: 'zh-Hant', start: '2026-12-20', title: '標題', summary: '摘要', source: '來源', source_lang: 'zh-Hant', source_date: '2026-12-20', url: 'https://news.test.tw/a', ...o })
const good = (o = {}) => ({ key: 'p1', category: 'food', lang: 'zh-Hant', start: '2026-12-20', title: '商品', shop: '店', price: 120, currency: 'TWD', affiliate: false, url: 'https://shop.test.tw/a', ...o })
const ad = (o = {}) => ({ key: 'a1', lang: 'zh-Hant', start: '2026-12-20', end: '2026-12-31', title: '廣告標題', sub: '一行說明', cta: '去看看', shop: '店', url: 'https://ad.test.tw/a', ...o })
const MAKE = { news, products: good, ads: ad }
const CATS = { news: [{ key: 'ai' }], products: [{ key: 'food' }] }
const doc = (o = {}) => ({ version: EXPLORE_VERSION, rev: 3, published_at: '2026-12-24T00:00:00Z', news_categories: [{ key: 'ai', label: 'AI 工具', sub: '各家更新' }], product_categories: [{ key: 'food', label: '食品' }], news: [news()], products: [good()], ads: [ad()], ...o })
const read = (d, o = {}) => readExplore(JSON.stringify(d), { now: NOW, ...o })
const problems = (kind, o) => itemProblems(kind, MAKE[kind](o), CATS).join('\n')
const many = (n, make, o = () => ({})) => Array.from({ length: n }, (_, i) => make({ key: `k${i}`, ...o(i) }))

const LIMITS = [
  ['news', 'title', 60], ['news', 'lang', 12], ['news', 'summary', 160], ['news', 'source', 40], ['news', 'source_lang', 12],
  ['products', 'shop', 40], ['products', 'currency', 3],
  ['ads', 'shop', 40], ['ads', 'sub', 60], ['ads', 'cta', 6],
]
for (const [kind, field, max] of LIMITS) {
  test(`${kind} 的 ${field} 剛好 ${max} 個字可以，多一個字就擋`, () => {
    assert.equal(problems(kind, { [field]: '😀'.repeat(max) }), '')
    assert.equal(problems(kind, { [field]: '😀'.repeat(max + 1) }), `${field} 超過 ${max} 個字`)
  })
}

const BAD = [
  ['news', { title: null }, '少了 title'],
  ['news', { title: '   ' }, '少了 title'],
  ['news', { title: 5 }, 'title 要是一行文字'],
  ['news', { title: '兩\n行' }, 'title 要是一行文字'],
  ['news', { key: 'Ab' }, 'key 只收小寫英數和 - _，40 個字內'],
  ['news', { key: 'a'.repeat(41) }, 'key 只收小寫英數和 - _，40 個字內'],
  ['news', { key: 12 }, 'key 只收小寫英數和 - _，40 個字內'],
  ['news', { category: undefined }, '分類「」不在清單裡'],
  ['news', { category: 'x' }, '分類「x」不在清單裡'],
  ['news', { points: ['好', '字'.repeat(161)] }, 'points 最多 5 條，每條 160 個字內'],
  ['news', { points: ['好', ''] }, 'points 最多 5 條，每條 160 個字內'],
  ['news', { points: 'abc' }, 'points 最多 5 條，每條 160 個字內'],
  ['news', { image: ['/explore/img/a.webp'] }, 'image 只收 /explore/img/ 底下的 webp 或 png'],
  ['news', { platforms: [] }, 'platforms 只收 desktop、phone、web'],
  ['news', { platforms: 'web' }, 'platforms 只收 desktop、phone、web'],
  ['news', { platforms: ['web', 'tv'] }, 'platforms 只收 desktop、phone、web'],
  ['products', { price: '120' }, 'price 要是數字'],
  ['products', { price: -1 }, 'price 要是數字'],
  ['products', { price: undefined }, 'price 要是數字'],
]
for (const [kind, patch, why] of BAD) test(`${kind} ${JSON.stringify(patch).slice(0, 50)} 會擋，並說原因`, () => assert.equal(problems(kind, patch), why))

test('下架日寫錯會擋；寫空的、同一天都可以', () => {
  assert.match(problems('ads', { end: '2026-13-01' }), /^end /)
  assert.match(problems('ads', { end: '明年' }), /^end /)
  for (const end of ['', undefined, '2026-12-20']) assert.equal(problems('ads', { end }), '')
})

test('可以寫的邊界值', () => {
  assert.equal(problems('products', { price: 0 }), '')
  assert.equal(problems('news', { source_date: '', points: Array(5).fill('字'.repeat(160)), platforms: ['web'], key: 'a'.repeat(40) }), '')
})

test('不是一筆資料的，不會讓檢查整個壞掉', () => {
  for (const x of [null, 'abc', 5, []]) assert.deepEqual(itemProblems('news', x, CATS), ['不是一筆資料'])
  const r = read(doc({ news: [null, [], news()], products: [good({ price: 'x' })], ads: [ad({ cta: '' })] }))
  assert.deepEqual(r.news.map(x => x.key), ['n1'])
  assert.deepEqual(r.dropped, ['news ：不是一筆資料', 'news ：不是一筆資料', 'products p1：price 要是數字', 'ads a1：少了 cta'])
  assert.match(publishProblems(doc({ news: [null] })).join('\n'), /^news 第 1 筆：不是一筆資料$/m)
})

test('清單不是陣列時，讀的那邊當成沒有，發佈會擋', () => {
  const d = doc({ news: { a: 1 }, products: null, ads: undefined, news_categories: null })
  const r = read(d)
  assert.deepEqual([r.ok, r.news, r.products, r.ad, r.newsCats, r.dropped], [true, [], [], null, [], []])
  const why = publishProblems(d)
  for (const x of ['少了 news', '少了 products', '少了 ads', 'news_categories 有一項不對、重複，或超過 12 項']) assert.ok(why.includes(x), x)
})

test('每一種最多幾筆：剛好可以，多一筆發佈會擋，讀的那邊只看前面', () => {
  for (const [kind, max] of [['news', 300], ['products', 300], ['ads', 60]]) {
    const at = n => doc({ [kind]: many(n, MAKE[kind]) }), over = `${kind} 超過 ${max} 筆`
    assert.equal(publishProblems(at(max)).includes(over), false)
    assert.equal(publishProblems(at(max + 1)).includes(over), true)
    if (kind !== 'ads') assert.equal(read(at(max + 1))[kind].length, max)
  }
})

test('分類：字太長、重複、代號不對、超過十二個，發佈會擋，讀的那邊跳過', () => {
  const c = o => ({ key: 'ai', label: 'AI', ...o }), why = 'news_categories 有一項不對、重複，或超過 12 項'
  const put = list => doc({ news_categories: list, news: [news()] })
  for (const bad of [c({ key: 'b', label: '字'.repeat(13) }), c({ key: 'b', sub: '字'.repeat(25) }), c({ key: 'B' }), c({ key: undefined }), c({ label: '' }), c(), null, 'x']) {
    assert.deepEqual(publishProblems(put([c(), bad])), [why], JSON.stringify(bad))
    assert.deepEqual(read(put([c(), bad])).newsCats, [{ key: 'ai', label: 'AI', sub: '' }])
  }
  assert.deepEqual(publishProblems(put([c({ label: '字'.repeat(12), sub: '字'.repeat(24) })])), [])
  assert.deepEqual(read(put([c({ sub: '說明' })])).newsCats, [{ key: 'ai', label: 'AI', sub: '說明' }])
  const list = n => [c(), ...many(n - 1, c)]
  assert.deepEqual(publishProblems(put(list(12))), [])
  assert.deepEqual(publishProblems(put(list(13))), [why])
  assert.equal(read(put(list(13))).newsCats.length, 12)
})

test('檔頭寫錯時，每一種都說得出原因', () => {
  for (const d of [null, 5, 'x', []]) assert.deepEqual([readExplore(JSON.stringify(d)).why, publishProblems(d)], ['不是一份內容檔', ['不是一份內容檔']])
  for (const [o, why] of [[{ rev: 1.5 }, 'rev 要是正整數'], [{ rev: '3' }, 'rev 要是正整數'], [{ published_at: '昨天' }, 'published_at 不是時間'], [{ published_at: 5 }, 'published_at 不是時間']]) {
    assert.deepEqual(read(doc(o)), { ok: false, why })
    assert.deepEqual(publishProblems(doc(o)), [why])
  }
  assert.equal(readExplore('{').ok, false)
})

test('同一個 key 出現兩次，讀的那邊只留第一筆', () => {
  const r = read(doc({ news: [news({ title: '先' }), news({ title: '後' })] }))
  assert.deepEqual(r.news.map(x => x.title), ['先'])
  assert.deepEqual(r.news[0].points, [], '沒寫重點就當成沒有重點')
})

test('新的一定在前，檔案裡怎麼排都一樣', () => {
  const list = ['2026-12-03', '2026-12-20', '2026-12-01', '2026-12-10', '2026-12-20'].map((start, i) => news({ key: `k${i}`, start }))
  assert.deepEqual(read(doc({ news: list })).news.map(x => x.key), ['k1', 'k4', 'k3', 'k0', 'k2'])
})

test('兩則廣告的時間：接得剛好不算重疊；沒寫下架日的會一直佔著', () => {
  const two = (a, b) => publishProblems(doc({ ads: [ad(a), ad({ key: 'a2', ...b })] })).length
  assert.equal(two({ start: '2026-12-01', end: '2026-12-10' }, { start: '2026-12-11', end: '2026-12-20' }), 0)
  assert.equal(two({ start: '2026-12-11', end: '2026-12-20' }, { start: '2026-12-01', end: '2026-12-10' }), 0)
  assert.equal(two({ start: '2026-12-01', end: '2026-12-10' }, { start: '2026-12-10', end: '2026-12-20' }), 1)
  assert.equal(two({ start: '2026-12-10', end: '2026-12-20' }, { start: '2026-12-01', end: '2026-12-10' }), 1)
  assert.equal(two({ start: '2026-12-01', end: undefined }, { start: '2027-06-01', end: '2027-06-02' }), 1)
  assert.equal(two({ start: '2027-06-01', end: '2027-06-02' }, { start: '2026-12-01', end: undefined }), 1)
  assert.equal(two({ platforms: ['phone', 'web'] }, { platforms: ['web'] }), 1)
  assert.equal(two({}, { platforms: ['web'] }), 1)
})

test('整份剛好 256 KB 可以，多一個位元組就擋，大小往上進位', () => {
  const size = d => textBytes(JSON.stringify(d, null, 1)), at = n => doc({ note: 'x'.repeat(n) }), base = size(at(0))
  assert.deepEqual(publishProblems(at(256 * 1024 - base)), [])
  assert.deepEqual(publishProblems(at(256 * 1024 - base + 1)), ['整份 257 KB，超過 256 KB，要先下架一些'])
})

test('日期和網址的邊界', () => {
  for (const s of ['2026-13-01', '2026-12-32', '2026-12-1', 20261224, null, ['2026-12-24']]) assert.equal(isDay(s), false, String(s))
  const long = n => `https://a.tw/${'x'.repeat(n - 13)}`
  assert.equal(isPublicHttps(long(1000)), true)
  for (const s of [long(1001), '', null, ['https://a.tw/'], 'https://a.tw/ b', ' https://a.tw/', 'https://a.tw/\u0001', 'https://a@a.tw/', 'https://:p@a.tw/', '不是網址']) assert.equal(isPublicHttps(s), false, String(s))
})
