import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NOTICE_CATS, noticeFriend } from '../../ui/lib/notice/notice.mjs'
import { createFirstSeen, filterNoticeFeed, noticeFeed } from '../../ui/lib/notice/notice-feed.mjs'
import { AsnNoticeFeedList } from '../../ui/parts/notice-feed-list.mjs'
import { AsnNoticePage } from '../../ui/parts/notice-page.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const LOCAL = { key: 'local-1', title: '本機通知', summary: '', t: 5, actions: [], dismissible: true }
const LOG = [
  { k: 'them', id: 'q1', t: 1, kind: 'notice:quota', node: 'Q', text: '額度用完\n請稍後' },
  { k: 'them', id: 'l1', t: 2, kind: 'notice:login', node: 'Q', text: '登入失效\n請重新登入' },
  { k: 'them', id: 'o1', t: 3, text: '舊通知沒有類型' },
]
const feedOf = locals => noticeFeed(LOG, { locals, firstSeen: createFirstSeen(), now: 10 })
const chips = m => m.findAll('.nt-chip').map(e => e.textContent.trim())
const chip = (m, label) => m.findAll('.nt-chip').find(e => e.textContent.trim() === label)
const openChips = m => m.trigger(m.find('.m-notice-filter'), 'click')
const allBtn = m => m.findByText('全部標為已讀')

test('_r8_1763_守門_寬版清單改用共用元件_不再自刻分類籤與通知列', () => {
  const html = read('ui/pages/list/list.html')
  assert.doesNotMatch(html, /nt-chip|nt-row|nt-all/)
  assert.match(html, /<asn-notice-feed-list /)
  assert.match(read('ui/pages/list/list.js'), /app\.component\('asn-notice-feed-list', AsnNoticeFeedList\)/)
})

test('_r8_1763_守門_窄版通知頁用同一個元件', () => {
  const src = read('ui/parts/notice-page.mjs')
  assert.match(src, /<asn-notice-feed-list [^>]*head-only/)
  assert.match(src, /AsnNoticeFeedList/)
  assert.match(read('ui/pages/list/list.html'), /<asn-notice-page [^>]*:unread-count="noticeUnreadN"[\s\S]*?@mark-all="markAllNotices"/)
})

test('_r8_1763_元件_寬版有分類籤_全部標為已讀_通知列_點列與按鈕各發事件', async () => {
  const rows = [{ key: 'a', title: '標題甲', summary: '摘要', t: 1, cat: 'quota', unread: true }, { key: 'b', title: '標題乙', summary: '', t: 2, cat: 'login', unread: false }]
  const m = mountComponent(AsnNoticeFeedList, { cats: NOTICE_CATS, cat: 'all', rows, unreadCount: 1, selKey: 'b', })
  assert.deepEqual(chips(m), NOTICE_CATS.map(c => c.label))
  assert.equal(m.findAll('.nt-row').length, 2)
  assert.ok(m.find('.nt-row.nt-unread .nt-dot'))
  assert.equal(m.findAll('.nt-row')[1].className.includes(' on'), true)
  assert.equal(allBtn(m).disabled, false)
  await m.trigger(allBtn(m), 'click')
  await m.trigger(m.findAll('.nt-row')[0], 'click')
  await m.trigger(chip(m, '額度'), 'click')
  assert.deepEqual(m.emitted('markAll'), [[]])
  assert.deepEqual(m.emitted('open'), [['a']])
  assert.deepEqual(m.emitted('update:cat'), [['quota']])
  m.unmount()
})

test('_r8_1763_元件_沒有未讀時全部標為已讀變灰_只放分類列時不畫通知列', async () => {
  const m = mountComponent(AsnNoticeFeedList, { cats: NOTICE_CATS, rows: [], unreadCount: 0 })
  assert.equal(allBtn(m).disabled, true)
  await m.trigger(allBtn(m), 'click')
  assert.deepEqual(m.emitted('markAll'), [])
  m.unmount()
  const h = mountComponent(AsnNoticeFeedList, { cats: NOTICE_CATS, rows: [], headOnly: true })
  assert.equal(chips(h).length, NOTICE_CATS.length)
  assertNoEl(h, 'ul')
  h.unmount()
})

test('_r8_1763_filterNoticeFeed_本機項沒有類型_只在全部出現', () => {
  const feed = feedOf([LOCAL])
  assert.equal(filterNoticeFeed(feed, 'all').length, 4)
  assert.deepEqual(filterNoticeFeed(feed, 'quota').map(m => m.id), ['q1'])
  assert.deepEqual(filterNoticeFeed(feed, 'other').map(m => m.id), ['o1'])
  for (const cat of NOTICE_CATS.slice(1)) assert.ok(!filterNoticeFeed(feed, cat.key).some(m => m.k === 'local'), cat.key)
})

test('_r8_1763_窄版_看得到分類_沒有全部標為已讀（進頁就自動已讀）', async () => {
  const m = mountComponent(AsnNoticePage, { unreadCount: 0 })
  await openChips(m)
  assert.deepEqual(chips(m), NOTICE_CATS.map(c => c.label))
  assert.ok(!allBtn(m))
  assertNoEl(m, '.nt-row')
  assert.equal(m.find('.empty-list').textContent, '還沒有通知。')
  m.unmount()
  const u = mountComponent(AsnNoticePage, { unreadCount: 2 })
  assert.ok(!allBtn(u))
  assert.deepEqual(u.emitted('markAll'), [])
  u.unmount()
})

test('_r8_1763_窄版_選了分類後本機通知隱藏_選回全部才出現', async () => {
  const rows = [LOCAL]
  const m = mountComponent(AsnNoticePage, { rows, unreadCount: 1 })
  await openChips(m)
  assert.ok(m.find('asn-notice-list'), '全部時顯示本機通知')
  await m.trigger(chip(m, '額度'), 'click')
  assertNoEl(m, 'asn-notice-list', '選了分類本機通知要隱藏')
  assert.equal(m.find('.asn-status').textContent, '這一類目前沒有通知。')
  await m.trigger(chip(m, '全部'), 'click')
  assert.ok(m.find('asn-notice-list'))
  m.unmount()
})

test('_r8_1763_窄版_有對話時只留該類通知_本機項只剩全部', async () => {
  const chat = noticeFriend({ unread: 0 })
  const m = mountComponent(AsnNoticePage, { chat, log: feedOf([LOCAL]), unreadCount: 0 })
  await openChips(m)
  assert.ok(m.find('chat-pane'))
  await m.trigger(chip(m, '額度'), 'click')
  assert.ok(m.find('chat-pane'), '額度類有一則')
  m.unmount()
  const only = mountComponent(AsnNoticePage, { chat, log: feedOf([LOCAL]).filter(x => x.k === 'local'), unreadCount: 0 })
  await openChips(only)
  await only.trigger(chip(only, '額度'), 'click')
  assertNoEl(only, 'chat-pane')
  assert.equal(only.find('.asn-status').textContent, '這一類目前沒有通知。')
  await only.trigger(chip(only, '全部'), 'click')
  assert.ok(only.find('chat-pane'))
  only.unmount()
})
