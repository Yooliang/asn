import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PAGE_TAB, settingPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { pageTitle } from '../../ui/lib/mobile/mobile-nav.mjs'
import { HOME_TAB, TABS, chatsUnread, noticeUnread, tabDot, tabLabel } from '../../ui/lib/mobile/mobile.mjs'
import { totalUnread } from '../../ui/lib/settings/prefs.mjs'
import { restoreMobileTab } from '../../ui/lib/chat/session.mjs'
import { NOTICE_ID } from '../../ui/lib/notice/notice.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'

test('「通知」是固定的最後一格（#1429）：四個分頁「夥伴／對話／設定／通知」', () => {
  assert.deepEqual(TABS, ['list', 'chats', 'me', 'notice'])
  assert.equal(tabLabel('notice'), '通知')
})

test('舊的存檔不會壞：navTab 舊值照舊、page（舊第四格）還原成通知、壞資料落回對話', () => {
  for (const old of ['list', 'chats', 'me', 'notice']) assert.equal(restoreMobileTab(old), old)
  assert.equal(restoreMobileTab('page'), 'notice', '存著舊第四格（通知）就回到通知分頁')
  for (const bad of [undefined, null, 5, 'x', '']) assert.equal(restoreMobileTab(bad), HOME_TAB)
})

test('設定裡的 notify 分類改叫「提醒與聲音」（手機、電腦一樣），沒有任何分類還叫「通知」', () => {
  assert.equal(pageTitle(settingPage('notify')), '提醒與聲音')
  assert.ok(!SETTING_CATS.some(c => c.title === '通知'), '電腦版的設定分類也不叫「通知」')
})

test('未讀紅點：通知有未讀第四格亮（內頁佔著也亮）；聊天的紅點掛在夥伴、不掛對話（#1429），而且不算通知', () => {
  const friends = [{ id: 'a', unread: 2 }, { id: NOTICE_ID, isNotice: true, unread: 3 }, { id: 'b', unread: 0 }]
  assert.equal(noticeUnread(friends), 3); assert.equal(totalUnread(friends), 5); assert.equal(chatsUnread(friends), 2)
  assert.equal(tabDot('notice', { chats: 2, notice: 3 }), true)
  assert.equal(tabDot('notice', { chats: 2, notice: 0 }), false)
  assert.equal(tabDot('list', { chats: 2, notice: 0 }), true, '聊天有未讀：紅點在夥伴'); assert.equal(tabDot('list', { chats: 0, notice: 3 }), false, '只有通知未讀：夥伴不亮')
  assert.equal(tabDot('chats', { chats: 9, notice: 9 }), false, '對話分頁不再掛紅點'); assert.equal(tabDot('me', { chats: 9, notice: 9 }), false)
  assert.equal(tabDot(PAGE_TAB, { chats: 9, notice: 3 }), true, '內頁佔著第四格時，通知的紅點亮在那一格'); assert.equal(tabDot(PAGE_TAB, { chats: 9, notice: 0 }), false)
  assert.equal(noticeUnread([]), 0); assert.equal(noticeUnread(null), 0); assert.equal(noticeUnread([{ id: NOTICE_ID, isNotice: true, unread: -1 }]), 0)
})
