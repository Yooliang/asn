import test from 'node:test'
import assert from 'node:assert/strict'
import { EXPLORE_GAP_MS, EXPLORE_STAY_MS, createExplore, createExploreImages, exploreCache, exploreState } from '../../ui/lib/explore/explore-store.mjs'
import { readExplore } from '../../ui/lib/explore/explore-content.mjs'
import { EXPLORE_URL, exploreImageUrl, fetchExplore } from '../../ui/lib/web/web-explore.mjs'

const START = Date.UTC(2026, 11, 24, 8)
const text = (rev, end) => JSON.stringify({ version: 1, rev, published_at: '2026-12-24T00:00:00Z', news_categories: [], product_categories: [], news: [], products: [], ads: [{ key: 'a', lang: 'zh', start: '2026-12-01', end, title: `第 ${rev} 版`, sub: '說明', cta: '看', shop: '店', url: 'https://ad.test.tw/' }] })
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const rig = ({ replies, storage = memory(), at = START }) => {
  const asked = [], logs = [], clock = { now: at }, st = exploreState()
  const api = { fetch: async etag => { asked.push(etag); const r = replies.shift(); if (r instanceof Error) throw r; return r } }
  return { asked, logs, clock, st, storage, x: createExplore({ st, api, cache: exploreCache(storage), platform: 'desktop', now: () => clock.now, log: s => logs.push(s) }) }
}
const fresh = (rev, end = '2026-12-31') => ({ same: false, etag: `"${rev}"`, text: text(rev, end) })

test('5 分鐘內打開十次只抓一次；過了再抓，並帶上次的標記', async () => {
  const r = rig({ replies: [fresh(1), { same: true, etag: '', text: '' }] })
  for (let i = 0; i < 10; i++) await r.x.open()
  assert.deepEqual(r.asked, [null])
  r.clock.now += EXPLORE_GAP_MS
  await r.x.open()
  assert.deepEqual(r.asked, [null, '"1"'])
  assert.equal(r.st.data.rev, 1)
})

test('同時打開兩次共用同一次', async () => {
  const r = rig({ replies: [fresh(1)] })
  await Promise.all([r.x.open(), r.x.open()])
  assert.equal(r.asked.length, 1)
})

test('按重試不受間隔限制，換到新的內容', async () => {
  const r = rig({ replies: [fresh(1), fresh(2)] })
  await r.x.open(); await r.x.open({ force: true })
  assert.equal(r.st.data.rev, 2)
})

test('一直停在探索頁：時間到了自己換，不上網；內容沒變就不重畫', async () => {
  const r = rig({ replies: [fresh(1, '2026-12-24')] })
  await r.x.open()
  const first = r.st.data
  r.clock.now += 60_000; r.x.stay()
  assert.equal(r.st.data, first)
  const shows = now => readExplore(text(1, '2026-12-24'), { now, platform: 'desktop' }).ad !== null
  let end = START
  while (shows(end)) end += 60_000
  const day = rig({ replies: [fresh(1, '2026-12-24')], at: end - 5 * 60_000 })
  await day.x.open()
  assert.equal(day.st.data.ad.key, 'a')
  day.clock.now += 10 * 60_000; day.x.stay()
  assert.equal(day.st.data.ad, null)
  assert.equal(day.asked.length, 1)
})

test('停在探索頁換過一次之後就不再重畫；正在抓的時候不會再問一次', async () => {
  const item = (key, start) => ({ key, category: 'ai', lang: 'zh', start, title: key, summary: '摘要', source: '來源', source_lang: 'zh', source_date: '', url: 'https://news.test.tw/' })
  const doc = JSON.parse(text(1, '2026-12-31'))
  const news = [item('n1', '2026-12-20'), item('n2', '2026-12-25')]
  const both = JSON.stringify({ ...doc, news_categories: [{ key: 'ai', label: 'AI' }], news })
  let turn = START
  while (readExplore(both, { now: turn }).news.length < 2) turn += 60_000
  const day = rig({ replies: [{ same: false, etag: '', text: both }], at: turn - 10 * 60_000 })
  await day.x.open()
  assert.deepEqual(day.st.data.news.map(x => x.key), ['n1'])
  day.clock.now += 20 * 60_000; day.x.stay()
  const after = day.st.data
  assert.deepEqual(after.news.map(x => x.key), ['n2', 'n1'])
  day.clock.now += 60_000; day.x.stay()
  assert.equal(day.st.data, after)
  let free = null
  const asked = [], x = createExplore({ st: exploreState(), api: { fetch: etag => { asked.push(etag); return new Promise(ok => { free = ok }) } }, cache: exploreCache(memory()), platform: 'desktop', now: () => day.clock.now, log() {} })
  const going = x.open()
  day.clock.now += EXPLORE_STAY_MS * 2; x.stay()
  assert.equal(asked.length, 1)
  free(fresh(1)); await going
})

test('第一次打開就沒網路：停著的時候半小時後自己再試', async () => {
  const r = rig({ replies: [new Error('斷線'), fresh(1)] })
  await r.x.open()
  r.clock.now += 60_000; r.x.stay()
  assert.equal(r.asked.length, 1)
  r.clock.now += EXPLORE_STAY_MS; r.x.stay(); await new Promise(ok => setImmediate(ok))
  assert.deepEqual([r.st.data.rev, r.st.failed], [1, false])
})

test('一直停在探索頁：半小時才問一次有沒有新的，斷線也不會每分鐘重試', async () => {
  const r = rig({ replies: [fresh(1), new Error('斷線'), fresh(2)] })
  r.x.stay()
  assert.equal(r.asked.length, 0)
  await r.x.open()
  r.clock.now += EXPLORE_STAY_MS; r.x.stay(); await new Promise(ok => setImmediate(ok))
  assert.equal(r.st.failed, true)
  for (let i = 0; i < 5; i++) { r.clock.now += 60_000; r.x.stay() }
  assert.equal(r.asked.length, 2)
  r.clock.now += EXPLORE_STAY_MS; r.x.stay(); await new Promise(ok => setImmediate(ok))
  assert.deepEqual([r.asked.length, r.st.data.rev, r.st.failed], [3, 2, false])
})

test('沒有網路時看得到上一次的，過期的廣告不出現', async () => {
  const storage = memory()
  await rig({ replies: [fresh(1, '2026-12-24')], storage }).x.open()
  const next = rig({ replies: [new Error('斷線')], storage, at: START + 86400000 })
  await next.x.open()
  assert.equal(next.st.data.rev, 1)
  assert.equal(next.st.data.ad, null)
  assert.equal(next.st.failed, true)
  assert.match(next.logs.join(), /斷線/)
})

test('先顯示上一次的，不等新的', async () => {
  const storage = memory()
  await rig({ replies: [fresh(1)], storage }).x.open()
  const next = rig({ replies: [fresh(2)], storage })
  const done = next.x.open()
  assert.equal(next.st.data.rev, 1)
  await done
  assert.equal(next.st.data.rev, 2)
})

for (const [name, reply] of [['不是 JSON', { same: false, etag: '', text: '<html>' }], ['太大', { same: false, etag: '', text: 'x'.repeat(256 * 1024 + 1) }], ['沒有內容', null]]) {
  test(`拿到的不能用（${name}）：留著上一次的，寫進紀錄`, async () => {
    const r = rig({ replies: [fresh(1), reply] })
    await r.x.open(); await r.x.open({ force: true })
    assert.equal(r.st.data.rev, 1)
    assert.equal(r.st.failed, true)
    assert.ok(r.logs.length)
  })
}

test('第一次就拿不到：沒有內容，標成讀不到', async () => {
  const r = rig({ replies: [new Error('逾時')] })
  await r.x.open()
  assert.equal(r.st.data, null)
  assert.equal(r.st.failed, true)
  assert.equal(r.st.busy, false)
})

test('圖只讀一次；讀不到回空字串並寫紀錄', async () => {
  const asked = [], logs = [], srcs = {}
  const images = createExploreImages({ srcs, log: s => logs.push(s), load: async p => { asked.push(p); if (p.includes('bad')) throw new Error('404'); return 'data:x' } })
  images.srcOf('/explore/img/a.png'); images.srcOf('/explore/img/a.png'); images.srcOf('/explore/img/bad.png')
  await new Promise(r => setTimeout(r, 0))
  assert.equal(asked.length, 2)
  assert.equal(images.srcOf('/explore/img/a.png'), 'data:x')
  assert.equal(images.srcOf('/explore/img/bad.png'), '')
  assert.match(logs.join(), /bad/)
  assert.equal(images.srcOf(''), '')
  assert.equal(asked.length, 2)
  images.again(); images.srcOf('/explore/img/a.png'); images.srcOf('/explore/img/bad.png')
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(asked.slice(2), ['/explore/img/bad.png'])
  images.broken('/explore/img/a.png')
  assert.equal(images.srcOf('/explore/img/a.png'), '')
  images.again(); images.srcOf('/explore/img/a.png')
  await new Promise(r => setTimeout(r, 0))
  assert.equal(images.srcOf('/explore/img/a.png'), 'data:x')
})

const response = (status, body = '', headers = {}) => ({ status, headers: { get: k => headers[k] ?? null }, text: async () => body })
test('網頁版：固定網址、不帶帳號、不跟轉址；沒變、正常、錯誤各自分得出來', async () => {
  const seen = []
  const go = (res, etag) => fetchExplore({ fetchFn: async (...a) => { seen.push(a); return res } }, { etag })
  assert.deepEqual(await go(response(200, '{}', { etag: '"1"' })), { same: false, etag: '"1"', text: '{}' })
  assert.deepEqual(await go(response(304), '"1"'), { same: true, etag: '', text: '' })
  await assert.rejects(go(response(500)), /500/)
  await assert.rejects(go(response(200, 'x'.repeat(256 * 1024 + 1))), /太大/)
  assert.ok(seen.every(([url, o]) => url === EXPLORE_URL && o.credentials === 'omit' && o.redirect === 'error'))
  assert.equal(seen[1][1].headers['if-none-match'], '"1"')
})

test('網頁版的圖只准我們自己的路徑', () => {
  assert.equal(exploreImageUrl('/explore/img/a.webp'), 'https://relay.myasn.app/explore/img/a.webp')
  for (const bad of ['/explore/img/../a.png', 'https://x.test/a.png', '/explore/img/a.svg', '']) assert.throws(() => exploreImageUrl(bad))
})
