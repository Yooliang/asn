import test from 'node:test'
import assert from 'node:assert/strict'
import { EXPLORE_CACHE_KEY, createExplore, createExploreImages, exploreCache, exploreState } from '../../ui/lib/explore/explore-store.mjs'
import { EXPLORE_MAX_BYTES, readExplore, textBytes } from '../../ui/lib/explore/explore-content.mjs'
import { exploreImageUrl, fetchExplore } from '../../ui/lib/web/web-explore.mjs'
import { EXPLORE_OPEN } from '../../ui/lib/core/flags.mjs'
import { EXPLORE_PREVIEW_KEY, exploreOn, explorePreview } from '../../ui/lib/explore/explore-flag.mjs'

const NOW = Date.UTC(2026, 11, 24, 8)
const ad = (o = {}) => ({ key: 'a', lang: 'zh', start: '2026-12-01', end: '2026-12-31', title: '標題', sub: '說明', cta: '看', shop: '店', url: 'https://ad.test.tw/', ...o })
const body = (rev, o = {}) => JSON.stringify({ version: 1, rev, published_at: '2026-12-24T00:00:00Z', news_categories: [], product_categories: [], news: [], products: [], ads: [ad()], ...o })
const box = (first = {}) => { const m = new Map(Object.entries(first)); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const warned = t => { const out = [], real = console.warn; console.warn = (...a) => out.push(a.join(' ')); t.after(() => { console.warn = real }); return out }
const rig = (replies, { cache, ...o } = {}) => {
  const clock = { now: NOW }, asked = [], logs = [], busy = [], st = exploreState()
  const api = { fetch: async etag => { asked.push(etag); busy.push(st.busy); const r = replies.shift(); if (r instanceof Error || typeof r === 'string') throw r; return r } }
  return { clock, asked, logs, busy, st, x: createExplore({ st, api, cache: cache ?? exploreCache(box()), platform: 'desktop', now: () => clock.now, log: s => logs.push(s), ...o }) }
}

test('一開始沒有內容、不在讀、也沒有失敗；讀的時候標成在讀，讀完放下', async () => {
  assert.deepEqual(exploreState(), { data: null, busy: false, failed: false })
  const r = rig([{ same: false, etag: '"1"', text: body(1) }])
  await r.x.open()
  assert.deepEqual([r.busy, r.st.busy, r.logs], [[true], false, []])
})

test('上次存的壞掉、少東西：當成沒有，說一聲，重新拿', async t => {
  const out = warned(t), load = raw => exploreCache(box({ [EXPLORE_CACHE_KEY]: raw })).load()
  assert.equal(exploreCache(box()).load(), null)
  assert.equal(out.length, 0)
  assert.equal(load('{壞'), null)
  assert.match(out[0], /探索上次存的內容壞了，重新拿：.*JSON/)
  for (const raw of ['null', '5', '{}', '{"text":5}']) assert.equal(load(raw), null, raw)
  assert.deepEqual(load('{"text":"x","etag":5}'), { etag: '', text: 'x' })
  assert.deepEqual(load('{"text":"x","etag":"e"}'), { etag: 'e', text: 'x' })
})

test('上次存的只讀一次；它的標記拿去問有沒有變，沒變就不用再下載', async () => {
  let loads = 0
  const r = rig([{ same: true }, { same: true }], { cache: { load: () => { loads++; return { etag: '"7"', text: body(7) } }, save() {} } })
  await r.x.open(); await r.x.open({ force: true })
  assert.deepEqual([loads, r.asked, r.st.data.rev, r.st.failed], [1, ['"7"', '"7"'], 7, false])
})

test('隔天再打開：不管有沒有變、有沒有網路，過期的都不再出現；剛抓過、不用上網時也一樣', async () => {
  const last = body(1, { ads: [ad({ end: '2026-12-24' })] })
  let gone = NOW
  while (readExplore(last, { now: gone }).ad) gone += 30_000
  for (const [name, wait, replies, asked] of [['沒變', 86400000, [{ same: true }], 2], ['沒網路', 86400000, [new Error('斷線')], 2], ['剛抓過', 60_000, [], 1]]) {
    const r = rig([{ same: false, etag: '', text: last }, ...replies])
    r.clock.now = gone - 30_000
    await r.x.open()
    assert.equal(r.st.data.ad?.key, 'a', name)
    r.clock.now += wait
    await r.x.open()
    assert.deepEqual([r.st.data.ad, r.asked.length], [null, asked], name)
  }
})

test('手上沒有東西，對方卻說沒變：當成拿不到', async () => {
  const r = rig([{ same: true, etag: '', text: '' }])
  await r.x.open()
  assert.deepEqual([r.st.data, r.st.failed], [null, true])
})

test('有幾筆不能用時寫進紀錄，最多列五筆；整份不能用時寫原因', async () => {
  const news = Array.from({ length: 7 }, (_, i) => ({ key: `bad${i}` }))
  const r = rig([{ same: false, etag: '', text: body(1, { news }) }, { same: false, etag: '', text: body(0) }])
  await r.x.open()
  assert.match(r.logs[0], /^探索有 7 筆不能用，其餘照顯示：/)
  assert.deepEqual([r.logs.length, r.logs[0].includes('bad4'), r.logs[0].includes('bad5')], [1, true, false])
  await r.x.open({ force: true })
  assert.deepEqual(r.logs.slice(1, 3), ['探索的內容不能用：rev 要是正整數', '拿不到探索的內容：內容檔的格式不對'])
})

test('大小剛好在上限可以收，多一個位元組就不收；沒有標記也收', async () => {
  const at = n => { const s = body(1, { note: '' }); return s.replace('"note":""', `"note":"${'x'.repeat(n - textBytes(s))}"`) }
  const ok = rig([{ same: false, etag: undefined, text: at(EXPLORE_MAX_BYTES) }, { same: true }])
  await ok.x.open(); await ok.x.open({ force: true })
  assert.deepEqual([ok.st.data.rev, ok.st.failed, ok.asked], [1, false, [null, null]])
  const big = rig([{ same: false, etag: '', text: at(EXPLORE_MAX_BYTES + 1) }])
  await big.x.open()
  assert.deepEqual([big.st.data, big.logs], [null, ['拿不到探索的內容：回來的不是內容檔']])
})

test('失敗的原因不是錯誤物件時也寫得出來', async () => {
  const r = rig(['沒有網路'])
  await r.x.open()
  assert.deepEqual(r.logs, ['拿不到探索的內容：沒有網路'])
  const logs = [], srcs = {}, images = createExploreImages({ srcs, log: s => logs.push(s), load: async p => { if (p === 'a') throw '不見了'; return p === 'b' ? null : 'data:c' } })
  for (const p of ['a', 'b', 'c']) images.srcOf(p)
  await new Promise(ok => setImmediate(ok))
  assert.deepEqual([logs, srcs], [['探索的圖讀不到 a：不見了'], { b: '', c: 'data:c' }])
})

test('試看：只有這台打開試看才算開；範例只在試看出現', async () => {
  assert.equal(explorePreview(box({ [EXPLORE_PREVIEW_KEY]: '1' })), true)
  assert.equal(exploreOn(box()), EXPLORE_OPEN)
  const text = body(1, { ads: [ad({ sample: true })] })
  for (const samples of [true, false]) {
    const r = rig([{ same: false, etag: '', text }], { samples })
    await r.x.open()
    assert.equal(Boolean(r.st.data.ad), samples)
  }
})

test('網頁版：沒有標記就不帶；回來沒有標記當成空的；剛好在上限可以收；圖的路徑要是文字', async () => {
  const seen = [], go = (text, etag) => fetchExplore({ fetchFn: async (...a) => { seen.push(a[1]); return { status: 200, headers: { get: () => null }, text: async () => text } } }, { etag })
  assert.deepEqual(await go('x'.repeat(EXPLORE_MAX_BYTES)), { same: false, etag: '', text: 'x'.repeat(EXPLORE_MAX_BYTES) })
  assert.deepEqual(seen[0].headers, {})
  assert.deepEqual([seen[0].cache, seen[0].referrerPolicy, seen[0].signal instanceof AbortSignal], ['no-cache', 'no-referrer', true])
  assert.throws(() => exploreImageUrl(['/explore/img/a.png']), /路徑不對/)
})
