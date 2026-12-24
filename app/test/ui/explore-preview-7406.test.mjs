import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'
import { EXPLORE_VERSION, readExplore } from '../../ui/lib/explore/explore-content.mjs'
import { AsnExplorePage } from '../../ui/parts/explore-page.mjs'
import { buildPreview, gather, previewHtml } from '../../../site_console/build-preview.mjs'

const AT = Date.parse('2026-12-24T04:00:00Z'), DAY = 86400000
const news = (key, o = {}) => ({ key, category: 'ai', lang: 'zh-Hant', start: '2026-12-20', title: `標題 ${key}`, summary: '摘要', points: [], source: '來源', source_lang: 'zh-Hant', source_date: '2026-12-23', url: `https://news.test.tw/${key}`, image: '', ...o })
const good = (key, o = {}) => ({ key, category: 'food', lang: 'zh-Hant', start: '2026-12-20', title: `商品 ${key}`, shop: '小店', price: 1200, currency: 'TWD', affiliate: false, url: `https://shop.test.tw/${key}`, image: '', ...o })
const DOC = {
  version: EXPLORE_VERSION, rev: 1, published_at: '2026-12-24T00:00:00Z',
  news_categories: [{ key: 'ai', label: 'AI 工具' }], product_categories: [{ key: 'food', label: '食品' }],
  news: [news('n1', { points: ['重點'] }), news('n2'), news('n3')], products: [good('p1', { affiliate: true }), good('p2'), good('later', { start: '2026-12-31' })],
  ads: [{ key: 'ad', lang: 'zh-Hant', start: '2026-12-20', title: '廣告標題', sub: '說明', cta: '去看看', shop: '咖啡店', url: 'https://ad.test.tw/', image: '' }],
}

const out = path.join(tmpDir('explore-preview-'), 'out')
buildPreview({ out })
const { AsnExplorePreview } = await import(pathToFileURL(path.join(out, 'ui/lib/preview/preview-page.mjs')).href)
const opened = []
const preview = show => mountComponent(AsnExplorePreview, { show, openLink: u => opened.push(u), loadImage: async () => '' })
const app = (platform, wide) => mountComponent(AsnExplorePage, { st: { data: readExplore(JSON.stringify(DOC), { now: AT, platform }), busy: false, failed: false }, srcOf: () => '', wide, headOutside: !wide, clock: () => AT })
const looks = m => { const html = m.find('.xp').outerHTML; m.unmount(); return html }

test('同一份內容，預覽畫出來的跟 App 一模一樣：電腦和手機', () => {
  assert.equal(looks(preview({ doc: DOC, at: AT, platform: 'desktop' })), looks(app('desktop', true)))
  assert.equal(looks(preview({ doc: DOC, at: AT, platform: 'phone' })), looks(app('phone', false)))
})

test('帶過來的每一個檔都跟 App 現在的一字不差', () => {
  const ui = path.join(out, 'ui'), made = new Set(['templates.js', 'vendor/vue.js', 'lib/preview/preview-page.mjs', 'lib/preview/preview-main.mjs'])
  const files = fs.readdirSync(ui, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(ui, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
  assert.ok(files.includes('parts/explore-page.mjs') && files.includes('parts/explore.css') && files.includes('themes/line/line.css'))
  for (const f of files.filter(x => !made.has(x))) assert.ok(fs.readFileSync(path.join(ui, f)).equals(fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url))), f)
})

test('日期調到下週，看得到那時才上架的商品', () => {
  const titles = at => { const m = preview({ doc: DOC, at, platform: 'desktop' }); const list = m.findAll('.xp-good-t').map(e => e.textContent); m.unmount(); return list }
  assert.ok(!titles(AT).includes('商品 later'))
  assert.ok(titles(AT + 8 * DAY).includes('商品 later'))
})

test('點商品只開那一個網址；預覽裡沒有任何送次數的程式', async () => {
  const m = preview({ doc: DOC, at: AT, platform: 'desktop' })
  await m.trigger(m.find('.xp-good'), 'click')
  assert.deepEqual(opened, ['https://shop.test.tw/p1'])
  m.unmount()
  for (const f of ['preview-page.mjs', 'preview-main.mjs']) assert.doesNotMatch(fs.readFileSync(path.join(out, 'ui/lib/preview', f), 'utf8'), /explore_count|[cC]ounter/)
})

test('內容壞了說得出原因，不是空白', () => {
  const m = preview({ doc: { version: 9 }, at: AT, platform: 'desktop' })
  assert.match(m.emitted('why').at(-1)[0], /version/)
  m.unmount()
})

test('帶檔案：跟著匯入和樣式裡的圖一路找到底，同一個只帶一次', () => {
  const src = { 'a/x.mjs': "import { b } from './b.mjs'\nexport * from '../c.mjs'", 'a/b.mjs': "import '../c.mjs'", 'c.mjs': '', 's.css': "a{background:url(img/p.webp)}b{background:url('data:x')}", 'img/p.webp': '' }
  assert.deepEqual([...gather(f => Buffer.from(src[f]), ['a/x.mjs', 's.css']).keys()].sort(), Object.keys(src).sort())
  assert.throws(() => previewHtml('<html></html>'), /樣式清單讀不出來/)
})
