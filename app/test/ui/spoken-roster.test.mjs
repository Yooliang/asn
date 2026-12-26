import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnRosterRow } from '../../ui/parts/roster-row.mjs'
import { AsnNoticeFeedList } from '../../ui/parts/notice-feed-list.mjs'
import { AsnAvatar } from '../../ui/lib/avatar/avatar-badge.mjs'
import { UsageBar } from '../../ui/lib/usage/usage-bar.mjs'
import { lampSay, tabSay } from '../../ui/lib/roster/tabs.mjs'
import { toastView } from '../../ui/lib/notice/toast-notify.mjs'

const read = f => readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('名單列：選中的那一位、未讀幾則，報讀軟體都念得到', () => {
  const on = mountComponent(AsnRosterRow, { name: '小甲', unread: 3, on: true })
  assert.equal(on.find('button').getAttribute('aria-current'), 'true')
  assert.equal(on.find('.unread').getAttribute('aria-label'), '3 則未讀')
  on.unmount()
  const off = mountComponent(AsnRosterRow, { name: '小甲' })
  assert.equal(off.find('button').hasAttribute('aria-current'), false)
  off.unmount()
})

test('狀態燈：名字後面沒有寫字的狀態才由燈念，不會念兩次', () => {
  assert.equal(lampSay('stopped'), '已停止')
  assert.equal(lampSay('away'), '暫離')
  for (const s of ['online', 'busy', 'offline', 'quota', undefined, 'constructor']) assert.equal(lampSay(s), '', String(s))
  const m = mountComponent(AsnAvatar, { status: 'stopped', say: '已停止' })
  assert.equal(m.find('.dp').getAttribute('role'), 'img')
  assert.equal(m.find('.dp').getAttribute('aria-label'), '已停止')
  m.unmount()
  const quiet = mountComponent(AsnAvatar, { status: 'online' })
  assert.equal(quiet.find('.dp').hasAttribute('role'), false)
  assert.equal(quiet.find('.dp').hasAttribute('aria-label'), false)
  quiet.unmount()
})

test('對話分頁：念出名字、狀態和未讀', () => {
  assert.equal(tabSay('小甲', { status: 'busy', unread: 2 }), '小甲，忙碌，2 則未讀')
  assert.equal(tabSay('小甲', { status: 'online', unread: 0 }), '小甲')
  assert.equal(tabSay('測試群', { status: 'offline', room: 'r1', unread: 1 }), '測試群，1 則未讀')
  assert.equal(tabSay('通知', { panel: 'notice', status: 'offline' }), '通知')
})

test('用量列的數字一直在變，不跟著一直念', () => {
  const m = mountComponent(UsageBar, { view: { mode: 'none', none: '沒有用量' } })
  assert.equal(m.find('.usage-bar').getAttribute('aria-live'), 'off')
  m.unmount()
})

test('右下角提示：念出是誰、說了什麼', () => {
  const view = q => toastView(new URLSearchParams(q), { isAvatarDataUrl: () => true, autoAvatarDataUrl: () => '' })
  assert.equal(view({ title: '小甲', line: '改好了' }).say, '小甲，改好了，開啟對話')
  assert.equal(view({}).say, '開啟對話')
  assert.match(read('pages/toast/toast.html'), /<button class="toast"[^>]* :aria-label="t\.say"/)
})

test('主畫面真的接上這幾個', () => {
  const html = read('pages/list/list.html')
  assert.match(html, /<asn-avatar [^>]*:say="lampSay\(c\.status\)"/)
  assert.match(html, /<asn-avatar [^>]*:say="lampSay\(x\.friend\.status\)"/)
  assert.match(html, /class="ctab"[^\n]*:aria-label="tabSay\(plain\(nickWithDevice\(t\)\), t\)"/)
  assert.match(html, /class="hero-dots"><button [^>]*:aria-current="i === adI \? 'true' : null"/)
})

test('通知列：選中的那一則念得到', () => {
  const row = { key: 'k', cat: 'other', title: '有新的登入', t: 0 }
  const m = mountComponent(AsnNoticeFeedList, { cats: [], rows: [row], unreadCount: 0, selKey: 'k', cat: 'all' })
  assert.equal(m.find('.nt-row').getAttribute('aria-current'), 'true')
  m.unmount()
})
