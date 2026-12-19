import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NOTICE_CAT_LABEL, NOTICE_CHAT_LEAD, NOTICE_SCREEN_LABEL } from '../../ui/lib/notice/notice.mjs'
import { AsnNoticeDetail } from '../../ui/parts/notice-detail.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const BASE = { key: 'k1', cat: 'quota', title: '額度用完', t: Date.now() - 60000, dev: '小甲的電腦' }

test('_5382_有通知時顯示標題_類別_裝置_時間', () => {
  const m = mountComponent(AsnNoticeDetail, { row: { ...BASE, rest: '請稍後再試' } })
  assert.equal(m.find('.nt-h').textContent, '額度用完')
  assert.equal(m.find('.nt-cat').textContent, NOTICE_CAT_LABEL.quota)
  assert.equal(m.find('.nt-dev').textContent, '小甲的電腦')
  assert.ok(m.find('time.nt-time').textContent.length > 0)
  assert.equal(m.find('.nt-body').textContent, '請稍後再試')
  assertNoEl(m, '.nt-none', '有通知不顯示空狀態')
  m.unmount()
})

test('_5382_內容一律當純文字_尖括號不被解析', () => {
  const m = mountComponent(AsnNoticeDetail, { row: { ...BASE, rest: '<b>不認得</b><img src=x>' } })
  const body = m.find('.nt-body')
  assert.equal(body.textContent, '<b>不認得</b><img src=x>')
  assertNoEl(body, 'b')
  assertNoEl(body, 'img')
  m.unmount()
})

test('_5382_沒有裝置名時不畫裝置欄', () => {
  const m = mountComponent(AsnNoticeDetail, { row: { ...BASE, dev: '', rest: 'x' } })
  assertNoEl(m, '.nt-dev')
  m.unmount()
})

test('_5382_有去處才出現動作鈕_點了發出去處', async () => {
  const go = { label: '去重新登入', kind: 'login' }
  const m = mountComponent(AsnNoticeDetail, { row: { ...BASE, rest: 'x', go } })
  const btn = m.findByText('去重新登入')
  assert.ok(btn)
  await m.trigger(btn, 'click')
  assert.deepEqual(m.emitted('go'), [[go]])
  m.unmount()
  const n = mountComponent(AsnNoticeDetail, { row: { ...BASE, rest: 'x' } })
  assertNoEl(n, '.nt-go')
  n.unmount()
})

test('_5382_通知對話型_內文加導引句_當時畫面摺疊且當純文字', () => {
  const m = mountComponent(AsnNoticeDetail, { row: { ...BASE, chat: { rest: '要選哪個<i>？</i>', screen: '1. 是\n2. 否' } } })
  const bodies = m.findAll('.nt-body').map(e => e.textContent)
  assert.deepEqual(bodies, ['要選哪個<i>？</i>', NOTICE_CHAT_LEAD])
  assert.equal(m.find('summary').textContent, NOTICE_SCREEN_LABEL)
  assert.equal(m.find('details .md-code code').textContent, '1. 是\n2. 否')
  m.unmount()
  const n = mountComponent(AsnNoticeDetail, { row: { ...BASE, chat: {} } })
  assert.deepEqual(n.findAll('.nt-body').map(e => e.textContent), [NOTICE_CHAT_LEAD])
  assertNoEl(n, 'details')
  n.unmount()
})

test('_5382_一般通知有終端畫面時用等寬區塊顯示不顯示一般內文', () => {
  const m = mountComponent(AsnNoticeDetail, { row: { ...BASE, screen: '> 1. 同意', rest: '不顯示' } })
  assert.equal(m.find('.md-code code').textContent, '> 1. 同意')
  assertNoEl(m, '.nt-body')
  m.unmount()
})

test('_5382_沒有通知時顯示空狀態_兩種句子由呼叫端給', () => {
  const a = mountComponent(AsnNoticeDetail, { row: null, emptyText: '從左邊選一則通知。' })
  assert.equal(a.find('.nt-none').textContent, '從左邊選一則通知。')
  assertNoEl(a, '.nt-h')
  a.unmount()
  const b = mountComponent(AsnNoticeDetail, { row: null, emptyText: '目前沒有通知。' })
  assert.equal(b.find('.nt-none').textContent, '目前沒有通知。')
  b.unmount()
})

test('_5382_守門_清單頁用共用詳情元件_不再有自刻的 notice-pane 與 notice-list', () => {
  const html = read('ui/pages/list/list.html'), css = read('ui/parts/style-settings.css'), feed = read('ui/parts/notice-feed-list.mjs'), detail = read('ui/parts/notice-detail.mjs')
  assert.match(html, /<asn-notice-detail /)
  assert.doesNotMatch(html, /class="[^"]*\bnotice-(pane|list)\b/)
  assert.doesNotMatch(css + feed + detail, /\.notice-(pane|list)\b|notice-(pane|list)"/)
  assert.doesNotMatch(html, /class="nt-meta"|class="nt-body"|noticeSelRow\.(title|rest)/)
  assert.doesNotMatch(detail, /v-html/)
  assert.match(read('ui/pages/list/list.js'), /app\.component\('asn-notice-detail', AsnNoticeDetail\)/)
})
