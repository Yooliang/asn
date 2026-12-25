import test from 'node:test'
import assert from 'node:assert/strict'
import { iconShapes } from '../../ui/lib/chat/line-icons.mjs'
import { EXPLORE_ALL, exploreCats, exploreDay, exploreNote, goodsIcon, goodsOf, hasAffiliate, isOwnSource, newsIcon, newsMeta, exploreNews, priceText } from '../../ui/lib/explore/explore-view.mjs'

const NOW = new Date(2026, 11, 24, 12, 0).getTime()

test('每個分類都有自己的圖示；不認得的用預設', () => {
  assert.deepEqual(['ai', 'learn', 'asn', '沒看過'].map(newsIcon), ['news', 'guide', 'restart', 'news'])
  assert.deepEqual(['food', 'life', 'digital', 'course', 'ai', 'stationery', '沒看過'].map(goodsIcon), ['cake', 'home', 'plug', 'guide', 'model', 'rename', 'bag'])
  for (const k of ['news', 'guide', 'restart', 'cake', 'home', 'plug', 'model', 'rename', 'bag', 'tiles']) assert.ok(iconShapes(k)?.length, k)
})

test('日期：今天、昨天、一週內寫星期，再早寫月日，跨年才寫年；還沒到的寫日期', () => {
  const day = s => exploreDay(s, NOW)
  assert.deepEqual(['', '2026-12-24', '2026-12-23', '2026-12-22', '2026-12-18', '2026-12-17', '2025-12-24', '2026-12-25', '2027-01-02'].map(day),
    ['', '今天', '昨天', '週二', '週五', '12月17日', '2025年12月24日', '12月25日', '2027年1月2日'])
})

test('價錢：台幣寫 NT$，其他寫幣別；小數最多兩位', () => {
  assert.deepEqual([priceText(1200, 'TWD'), priceText(0, 'TWD'), priceText(9.999, 'USD'), priceText(12.345, 'USD')], ['NT$ 1,200', 'NT$ 0', 'USD 10', 'USD 12.35'])
})

test('來源那一行：少哪個就略過哪個', () => {
  const cats = [{ key: 'learn', label: '教學' }, { key: 'ai', label: 'AI 工具' }]
  assert.equal(newsMeta({ category: 'ai', source: '甲報', source_date: '2026-12-24' }, cats, NOW), 'AI 工具・甲報・今天')
  assert.equal(newsMeta({ category: 'x', source: '甲報', source_date: '' }, cats, NOW), '甲報')
})

test('自己的來源不用再標看原文；沒有網址不會壞', () => {
  assert.deepEqual(['https://myasn.app/a', 'https://github.com/Yooliang/asn/x', 'https://myasn.app.test.tw/', undefined].map(isOwnSource), [true, true, false, false])
})

test('還沒有內容時，分類只有全部，消息和商品是空的', () => {
  assert.deepEqual(exploreCats(null).map(c => [c.key, c.icon]), [[EXPLORE_ALL, 'tiles']])
  assert.deepEqual([exploreNews(null, EXPLORE_ALL), goodsOf(null)], [[], []])
  const data = { newsCats: [{ key: 'learn', label: '教學', sub: '' }], news: [{ category: 'ai' }, { category: 'learn' }], products: [{ category: 'food', affiliate: false }, { category: 'life', affiliate: true }] }
  assert.deepEqual(exploreCats(data)[1], { key: 'learn', label: '教學', sub: '', icon: 'guide' })
  assert.deepEqual([exploreNews(data, EXPLORE_ALL).length, exploreNews(data, 'learn').length, goodsOf(data).length, goodsOf(data, 'food').length], [2, 1, 2, 1])
  assert.deepEqual([hasAffiliate(data.products), hasAffiliate(goodsOf(data, 'food'))], [true, false])
})

test('提示：有內容又沒失敗就不說話；失敗才給重試；重試中改成讀取中', () => {
  const note = (data, failed, busy) => { const n = exploreNote({ data, failed, busy }); return n && [n.kind, n.retry, Boolean(n.text)] }
  assert.deepEqual([note({}, false, false), note({}, true, false), note(null, true, false), note(null, true, true), note(null, false, true), note(null, false, false)],
    [null, ['unreadable', true, true], ['unreadable', true, true], ['busy', false, false], ['busy', false, false], ['busy', false, false]])
})
