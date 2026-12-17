import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FOURTH_KEEP_MS, PAGE_TAB, acctPage, fourthOnNotice, fourthExpired, fourthMsLeft, guidePage, normalizePage, pageLayers, settingPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { pageTitle } from '../../ui/lib/mobile/mobile-nav.mjs'
import { TABS, isNewNotice, noticeLastAt, tabIndex, tabLabel, tabList } from '../../ui/lib/mobile/mobile.mjs'

const read = (...p) => fs.readFileSync(new URL(`../../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('內頁描述：設定分類、指引、設備與帳號；壞資料一律 null 或退回列表；內頁的層', () => {
  assert.deepEqual(settingPage('notify'), { kind: 'setting', cat: 'notify' })
  assert.equal(settingPage('devices'), null, '設備與帳號不是設定的一般分類頁')
  assert.equal(settingPage('nope'), null)
  assert.deepEqual(guidePage(), { kind: 'guide', guide: '' }); assert.deepEqual(guidePage('faq'), { kind: 'guide', guide: 'faq' }); assert.deepEqual(guidePage('../x'), { kind: 'guide', guide: '' })
  assert.deepEqual(acctPage(), { kind: 'acct', node: '' }); assert.deepEqual(acctPage(5), { kind: 'acct', node: '' }); assert.deepEqual(acctPage('W'), { kind: 'acct', node: 'W' })
  for (const bad of [null, undefined, 5, 'x', {}, { kind: 'ops' }, { kind: 'setting', cat: 'devices' }]) assert.equal(normalizePage(bad), null, JSON.stringify(bad))
  assert.deepEqual(pageLayers(guidePage('faq')), [guidePage(), guidePage('faq')], '指引單篇下面是篇目列表')
  assert.deepEqual(pageLayers(acctPage('W')), [acctPage(), acctPage('W')], '設備細部下面是設備列表')
  assert.deepEqual(pageLayers(settingPage('about')), [settingPage('about')])
  assert.deepEqual(pageLayers(null), [])
})

test('頁籤列：永遠四個「夥伴／對話／設定／通知」（#1429）；有內頁時第四格暫時換成內頁、字換成內頁的標題', () => {
  assert.deepEqual(tabList(null), TABS)
  assert.deepEqual(TABS, ['list', 'chats', 'me', 'notice'])
  assert.deepEqual(TABS.map(t => tabLabel(t)), ['夥伴', '對話', '設定', '通知'])
  const withPage = tabList({ page: guidePage(), from: 'me', leftAt: 0 })
  assert.deepEqual(withPage, ['list', 'chats', 'me', PAGE_TAB], '有內頁時第四格（通知那一格）換成內頁')
  assert.equal(tabIndex(PAGE_TAB, withPage), 3); assert.equal(tabIndex('me', withPage), 2, '設定還是第三格')
  assert.equal(tabLabel(PAGE_TAB, '使用指引'), '使用指引', '第四格的字是內頁的標題'); assert.equal(tabLabel(PAGE_TAB), '通知', '沒給標題就是通知')
  assert.equal(pageTitle(settingPage('notify')), '提醒與聲音', '設定的 notify 分類叫「提醒與聲音」（不和通知分頁撞名）')
  assert.equal(pageTitle(acctPage('W')), '設備')
  assert.equal(pageTitle(guidePage()), '使用指引')
  assert.notEqual(pageTitle(guidePage('faq')), '使用指引', '單篇用那一篇的標題'); assert.ok(pageTitle(guidePage('faq')))
  assert.equal(pageTitle(null), '')
})

test('計時：leftAt 為 0 表示正在看、不會到期；離開滿 3 分鐘才算到期；剩餘時間；新通知只在已離開時讓回第四格', () => {
  const f = { page: settingPage('about'), from: 'me', leftAt: 0 }
  assert.equal(fourthExpired(f, 10 ** 12), false, '正在看不會到期')
  const left = { ...f, leftAt: 100 }
  assert.equal(fourthExpired(left, 100 + FOURTH_KEEP_MS - 1), false)
  assert.equal(fourthExpired(left, 100 + FOURTH_KEEP_MS), true)
  assert.equal(fourthMsLeft(left, 100 + 60000), FOURTH_KEEP_MS - 60000); assert.equal(fourthMsLeft(f, 5), Infinity)
  assert.equal(FOURTH_KEEP_MS, 180000)
  assert.equal(fourthOnNotice(null), null); assert.equal(fourthOnNotice(f).page.kind, 'setting', '還沒離開（leftAt＝0）留著'); assert.equal(fourthOnNotice(left), null, '已離開就讓回給通知')
})

test('判斷新通知看最新一則的時間，不看未讀數：名單重載（通知列先不見再出現、未讀 0→N）不算；標已讀不算（#1430 審查）', () => {
  const N = (lastAt, unread = 0) => ({ id: 'notice', isNotice: true, lastAt, unread })
  assert.equal(noticeLastAt([N(500, 2)]), 500); assert.equal(noticeLastAt([]), null); assert.equal(noticeLastAt(null), null); assert.equal(noticeLastAt([N(0, 3)]), null, '沒有時間＝還沒收過')
  // 依序是 watch 看到的值：舊值、新值
  const fired = seq => seq.slice(1).map((n, i) => isNewNotice(seq[i], n))
  assert.deepEqual(fired([noticeLastAt([N(500, 2)]), noticeLastAt([]), noticeLastAt([N(500, 2)])]), [false, false], '名單重載：500 → 沒有 → 500，不算新通知')
  assert.deepEqual(fired([null, 500]), [false], '剛載入（沒有 → 有）不算')
  assert.deepEqual(fired([500, 500]), [false], '標成已讀：時間不變，不算')
  assert.deepEqual(fired([500, 900]), [true], '真的來了一則新的：算')
  assert.deepEqual(fired([900, 500]), [false])
})

test('滑動分頁控制器：跟手位移與吸附只用交進去的 index／count，頁數不寫死；通知分頁的對話窗格唯讀、不接送出', () => {
  const pager = read('ui', 'lib', 'core/swipe-pager.mjs')
  assert.match(pager, /swipeTarget\(\{ index: index\(\), dx, dt: now\(\) - t0, width, count: count\(\), loop \}\)/)
  assert.match(pager, /pagerShift\(index\(\), dx - state\.base, count\(\)\)/)
  const page = fs.readFileSync(new URL('../../ui/parts/notice-page.mjs', import.meta.url), 'utf8')
  assert.match(page, /<chat-pane v-if="chat" :friend="chat"/); assert.doesNotMatch(page, /@send|call-api|dict-api/)
})
