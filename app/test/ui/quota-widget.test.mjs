import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { readAgo, createDragOrClick, noteOf } from '../../ui/lib/account/quota-widget.mjs'

const vectors = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/quota-widget-view.json', import.meta.url), 'utf8'))
const views = new Map(vectors.cases.map(c => [c.name, c.view]))
const answer = (name, more = {}) => ({ quota_widget_view: { signed_in: true, failed: false, view: views.get(name), ...more } })

const sizes = []
globalThis.ResizeObserver = class { constructor(fn) { sizes.push(fn) } observe() {} }
const page = await openPage('pages/quota-widget/quota-widget.html', { state: { signedIn: true }, table: { ...answer('平常'), quota_widget_prefs: { pinned: false, folded: false }, quota_widget_fit: true, quota_widget_pin: null, quota_widget_fold: null, quota_widget_drag: null } })
const $ = s => page.doc.querySelector(s)
const $$ = s => [...page.doc.querySelectorAll(s)]
const words = el => el?.textContent.replace(/\s+/g, ' ').trim() ?? ''
const press = async label => { $(`.qw-tool[aria-label="${label}"]`).click(); await page.win.Vue.nextTick() }
const show = async (name, more, ready) => {
  page.answer(answer(name, more))
  await page.emit('auth-signed-out', null)
  await waitFor(ready, { what: name })
}
const rowsAre = n => () => $$('.qw-rows .qw-row').length === n
await waitFor(rowsAre(7), { what: '小工具畫出帳號' })

test('每個帳號一列，同一家只有第一列有圖示，沒有 5 小時的那格是空的，哪裡都沒有「使用中」', () => {
  const rows = $$('.qw-rows .qw-row')
  assert.deepEqual(rows.map(r => words(r.querySelector('.qw-name'))), ['lin.home', 'lin.work', 'office.taipei', 'lin.work', 'lin.work', 'team.a', 'lin.home'])
  assert.deepEqual(rows.map(r => Boolean(r.querySelector('img.qw-icon[src^="data:image/svg+xml,"]'))), [true, false, false, true, true, false, true])
  const grok = rows[3].querySelectorAll('.qw-cell')
  assert.equal(words(grok[0]), '')
  assert.equal(words(grok[1]), '57%')
  assert.doesNotMatch(words($('#app')), /使用中/)
})

test('帳號超過八個：收成一行，點開列出全部，再點收起', async () => {
  await show('超過八個', {}, rowsAre(8))
  assert.equal(words($('.qw-more')), '還有 3 個帳號，1 個要重新登入')
  $('.qw-more').click()
  await page.win.Vue.nextTick()
  assert.equal($$('.qw-rows .qw-row').length, 11)
  assert.equal(words($('.qw-more')), '收起')
  $('.qw-more').click()
})

test('快用完寫紅字、什麼時候重置，和同一家還有誰能用；要重新登入只有那一列寫字', async () => {
  await show('快用完', {}, () => $$('.qw-note').length === 2)
  assert.deepEqual($$('.qw-note').map(words), ['Claude lin.work 快用完，約 1 小時 20 分後重置', 'office.taipei 還剩 95%'])
  assert.ok($$('.qw-t-low').some(b => words(b) === '6%'))
  await show('一個要重新登入', {}, () => $('.qw-word'))
  assert.deepEqual($$('.qw-word').map(words), ['登入過期'])
})

test('讀失敗：舊的還在就留著並寫讀不到；一個帳號都沒有也寫清楚', async () => {
  await show('平常', { failed: true }, () => words($('[role="status"]')) === '讀不到額度，稍後會再試')
  assert.equal($$('.qw-rows .qw-row').length, 7)
  await show('沒有帳號', {}, () => words($('[role="status"]')) === '還沒有帳號回報額度')
})

test('收成一條：每家一個，滑鼠停上去列出那家所有帳號；再按展開回來', async () => {
  await show('平常', {}, rowsAre(7))
  await press('收成一條')
  assert.deepEqual($$('.qw-brief').map(words), ['88%週三', '63%週六', '90%週日', '57%週五'])
  assert.ok(!$('.qw-tip'))
  $('.qw-brief').dispatchEvent(new page.win.MouseEvent('mouseenter'))
  await page.win.Vue.nextTick()
  assert.deepEqual($$('.qw-tip-row').map(words), ['lin.home每週 88%週三重置', 'lin.work每週 41%週四重置', 'office.taipei每週 97%週一重置'])
  await press('展開')
  assert.ok(!$('.qw-pill'))
})

test('固定沒做成：按鈕不變，畫面寫沒有做成；再按一次成了就收掉', async () => {
  page.answer({ quota_widget_pin: () => { throw new Error('locked') } })
  await press('固定在最上層')
  await waitFor(() => words($('[role="status"]')) === '這一步沒有做成，請再試一次', { what: '沒做成的字' })
  assert.equal($('.qw-tool[aria-label="固定在最上層"]').getAttribute('aria-pressed'), 'false')
  page.answer({ quota_widget_pin: null })
  await press('固定在最上層')
  await waitFor(() => $('.qw-tool[aria-label="固定在最上層"]').getAttribute('aria-pressed') === 'true', { what: '固定好了' })
  assert.ok(!$('[role="status"]'))
})

test('視窗貼著下緣時往上長', async () => {
  for (const fn of sizes) fn()
  await waitFor(() => $('.qw').classList.contains('qw-up'), { what: '改成往上長' })
})

test('還沒登入：只給去登入', async () => {
  page.answer({ quota_widget_view: { signed_in: false, failed: false, view: null } })
  await page.emit('auth-signed-out', null)
  await waitFor(() => $('.qw-login'), { what: '登入提示' })
  assert.equal(words($('.qw-link')), '去登入')
  assert.ok(!$('.qw-row'))
})

test('按住移動才是拖，沒移動就是點；右鍵不算', () => {
  const did = []
  const hand = createDragOrClick({ drag: () => did.push('drag'), click: () => did.push('click') })
  const at = (screenX, screenY, button = 0) => ({ screenX, screenY, button })
  hand.down(at(0, 0)); hand.move(at(2, 2)); hand.up()
  hand.down(at(0, 0)); hand.move(at(9, 0)); hand.move(at(20, 0)); hand.up()
  hand.down(at(0, 0, 2)); hand.up()
  hand.down(at(0, 0)); hand.cancel(); hand.up()
  assert.deepEqual(did, ['click', 'drag'])
})

test('多久以前讀的寫得出來；還沒讀到就說讀不到', () => {
  assert.equal(readAgo(null, 0), '')
  assert.equal(readAgo(1000, 0), '剛剛')
  assert.equal(readAgo(0, 59 * 60_000), '59 分鐘前')
  assert.equal(readAgo(0, 3 * 3_600_000 + 5), '3 小時前')
  assert.equal(noteOf({ failed: true, view: null }), '讀不到額度，稍後會再試')
})

test('點一下送給名單去開帳號頁，名單那頭有接', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.match(src, /c\.op === 'open-accounts'\) await openPanel\('setting', 'accounts'\)/)
})
