import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { endAt, itemProblems, itemState, publishProblems, readExplore, startAt, timePhase } from '../../ui/lib/explore/explore-content.mjs'

const CATS = { news: [], products: [{ key: 'food', label: '食品' }] }
const good = (o = {}) => ({ key: 'p1', category: 'food', lang: 'zh-Hant', start: '2026-12-25T09:30+08:00', title: '商品', shop: '店', price: 120, currency: 'TWD', affiliate: false, url: 'https://shop.test.tw/a', ...o })
const ad = (key, start, end) => ({ key, start, end, lang: 'zh-Hant', title: '廣告', sub: '說明', cta: '去看看', shop: '店', url: 'https://ad.test.tw/a' })
const doc = (o = {}) => ({ version: 1, rev: 3, published_at: '2026-12-24T00:00:00Z', news_categories: [], product_categories: CATS.products, news: [], products: [], ads: [], ...o })
const seen = (d, now) => readExplore(JSON.stringify(d), { now: Date.parse(now) }).products.map(x => x.key)

test('#7403 時間到了，同一份內容檔重新讀就看得到；過了下架時間就看不到', () => {
  const d = doc({ products: [good({ end: '2026-12-25T18:00+08:00' })] })
  assert.deepEqual(['2026-12-25T09:29:59+08:00', '2026-12-25T09:30:00+08:00', '2026-12-25T17:59:59+08:00', '2026-12-25T18:00:00+08:00'].map(at => seen(d, at)), [[], ['p1'], ['p1'], []])
})

test('#7403 只寫日期照台灣時間：那天零點上架，結束那天過完才下架；沒寫結束就一直在', () => {
  const d = doc({ products: [good({ start: '2026-12-25', end: '2026-12-26' })] })
  assert.deepEqual(['2026-12-24T23:59:59+08:00', '2026-12-25T00:00:00+08:00', '2026-12-26T23:59:59+08:00', '2026-12-27T00:00:00+08:00'].map(at => seen(d, at)), [[], ['p1'], ['p1'], []])
  assert.equal(endAt(good({ end: '' })), Infinity)
  assert.deepEqual(seen(doc({ products: [good()] }), '2030-01-01T00:00:00Z'), ['p1'])
})

test('#7403 時間要是真的、要帶時區；下架要晚於上架', () => {
  const why = o => itemProblems('products', good(o), CATS)
  for (const ok of ['2026-12-25', '2026-12-25T09:30Z', '2026-12-25T09:30:15-05:00']) assert.deepEqual(why({ start: ok }), [], ok)
  for (const bad of ['2026-12-25T09:30', '2026-12-25 09:30+08:00', '2026-02-30T09:30+08:00', '2026-12-25T24:00+08:00', '2026-12-25T09:30+0800', '2026-12-25T09:30+15:00', '', undefined, 20261225]) assert.deepEqual(why({ start: bad }), ['start 要是真的日期，或帶時區的時間'], String(bad))
  assert.deepEqual(why({ end: '明天' }), ['end 要是真的日期，或帶時區的時間'])
  for (const end of ['2026-12-25T09:29+08:00', '2026-12-25T09:30+08:00', '2026-12-25T01:30Z', '2026-12-24']) assert.deepEqual(why({ end }), ['下架時間要晚於上架時間'], end)
  assert.deepEqual(why({ end: '2026-12-25' }), [], '當天結束')
})

test('#7403 草稿、排好時間、上架中、過期、已下架', () => {
  const x = good({ end: '2026-12-26T00:00+08:00' }), at = Date.parse('2026-12-25T12:00+08:00')
  assert.deepEqual(['draft', 'listed', 'unlisted'].map(s => itemState(s, x, at)), ['draft', 'live', 'unlisted'])
  assert.deepEqual([startAt(x) - 1, startAt(x), endAt(x) - 1, endAt(x)].map(n => timePhase(x, n)), ['scheduled', 'live', 'live', 'ended'])
})

test('#7403 廣告前後接著排可以，重疊一分鐘就不行；用不同時區寫也算得對', () => {
  const pair = (end, start) => publishProblems(doc({ ads: [ad('a1', '2026-12-25T09:00+08:00', end), ad('a2', start, '2026-12-26T09:00+08:00')] }))
  assert.deepEqual(pair('2026-12-25T12:00+08:00', '2026-12-25T12:00+08:00'), [])
  assert.deepEqual(pair('2026-12-25T12:00+08:00', '2026-12-25T04:00Z'), [])
  assert.deepEqual(pair('2026-12-25T12:01+08:00', '2026-12-25T04:00Z'), ['廣告 a1 和 a2 的時間重疊，同一時間只能放一則'])
})

test('#7403 消息照上架時刻排，寫日期的和寫時間的混在一起也對', () => {
  const news = (key, start) => ({ key, start, lang: 'zh-Hant', category: 'ai', title: '標題', summary: '摘要', source: '來源', source_lang: 'zh-Hant', source_date: '', url: 'https://n.test.tw/a' })
  const d = doc({ news_categories: [{ key: 'ai', label: 'AI' }], news: [news('day', '2026-12-25'), news('late', '2026-12-25T10:00+08:00'), news('utc', '2026-12-25T01:00Z'), news('old', '2026-12-24T23:00+08:00')] })
  assert.deepEqual(readExplore(JSON.stringify(d), { now: Date.parse('2026-12-26T00:00+08:00') }).news.map(x => x.key), ['late', 'utc', 'day', 'old'])
})

test('#7403 電腦的時區不是台灣，上下架的時刻一樣', () => {
  const url = new URL('../../ui/lib/explore/explore-content.mjs', import.meta.url).href
  const code = `const { startAt, endAt } = await import(${JSON.stringify(url)}); console.log(JSON.stringify(['2026-12-25', '2026-12-25T09:30+08:00'].map(d => [startAt({ start: d }), endAt({ end: d })])))`
  const run = TZ => execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ }, encoding: 'utf8' }).trim()
  const want = JSON.stringify([['2026-12-25T00:00+08:00', '2026-12-26T00:00+08:00'], ['2026-12-25T09:30+08:00', '2026-12-25T09:30+08:00']].map(p => p.map(s => Date.parse(s))))
  assert.deepEqual(['Asia/Taipei', 'America/Los_Angeles', 'Pacific/Kiritimati'].map(run), [want, want, want])
})
