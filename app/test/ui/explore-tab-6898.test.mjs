import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EXPLORE_OPEN } from '../../ui/lib/core/flags.mjs'
import { EXPLORE_PREVIEW_KEY, EXPLORE_TAB, exploreOn } from '../../ui/lib/explore/explore-flag.mjs'
import { afterExplore } from '../../ui/lib/explore/explore-beside.mjs'
import { FIXED_TABS, TOP_TABS, TOP_TABS_LINE, lineTabsOf, topTabsOf } from '../../ui/lib/roster/tabs.mjs'
import { TABS, phoneTabsOf } from '../../ui/lib/mobile/mobile.mjs'
import { DESK_TAB_OF_PHONE, PHONE_TAB_OF_DESK } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { restoreMobileTab } from '../../ui/lib/chat/session.mjs'
import { withoutNoticeTabs } from '../../ui/lib/notice/notice.mjs'
import { viewingRefillPlan } from '../../ui/lib/core/foreground-refill.mjs'
import { iconShapes, tabIcon } from '../../ui/lib/chat/line-icons.mjs'

const html = readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const keys = list => list.map(t => t.key)

test('開關預設關著：電腦和手機都是原本的四個分頁', () => {
  assert.equal(EXPLORE_OPEN, false)
  assert.equal(exploreOn({ getItem: () => null }), false)
  assert.deepEqual(keys(TOP_TABS), ['partners', 'chats', 'settings', 'notice'])
  assert.deepEqual(keys(TOP_TABS_LINE), ['partners', 'chats', 'notice', 'settings'])
  assert.deepEqual(TABS, ['list', 'chats', 'me', 'notice'])
  assert.ok(!keys(FIXED_TABS).includes('explore'))
  assert.equal(restoreMobileTab('explore'), 'chats')
})

test('只有這台自己打開試看才開', () => {
  assert.equal(exploreOn({ getItem: k => (k === EXPLORE_PREVIEW_KEY ? '1' : null) }), true)
  assert.equal(exploreOn({ getItem: () => 'true' }), false)
})

test('打開後照功能排：對話、探索、通知、設定；電腦和手機同一個順序', () => {
  assert.deepEqual(keys(topTabsOf(true)), ['partners', 'chats', 'explore', 'notice', 'settings'])
  assert.deepEqual(keys(lineTabsOf(true)), ['partners', 'chats', 'explore', 'notice', 'settings'])
  assert.deepEqual(phoneTabsOf(true), ['list', 'chats', 'explore', 'notice', 'me'])
  assert.equal(topTabsOf(true)[2].label, '探索')
})

test('電腦和手機的分頁對得起來，都有圖示', () => {
  for (const key of keys(topTabsOf(true))) assert.equal(DESK_TAB_OF_PHONE[PHONE_TAB_OF_DESK[key]], key)
  assert.ok(iconShapes(tabIcon('explore')).length)
})

test('探索的分頁不存檔、不還原，回到前景也不拿它去讀對話', () => {
  assert.deepEqual(withoutNoticeTabs(['a', EXPLORE_TAB, 'b']), ['a', 'b'])
  assert.equal(viewingRefillPlan({ active: EXPLORE_TAB }), null)
})

test('頁面：探索那一格跟著開關，電腦版列表下面的小廣告在這一頁照樣在，手機那一頁不重複放', () => {
  assert.match(html, /<section class="nsw-pg" data-page="explore" v-if="explore\.on"/)
  assert.match(html, /<div class="ad-wrap" v-if="ads\.length && \(paneOnly === '' \|\| topShown !== 'explore'\)">/)
  assert.ok(!html.includes('商城'))
})

test('電腦版離開探索：收掉探索那一頁，右邊回到原本開著的對話', () => {
  const at = (tabs, active) => ({ tabs, active })
  assert.deepEqual(afterExplore(at(['a', 'b', EXPLORE_TAB], EXPLORE_TAB), 'a'), at(['a', 'b'], 'a'))
  assert.deepEqual(afterExplore(at([EXPLORE_TAB], EXPLORE_TAB), ''), at([], ''))
  assert.deepEqual(afterExplore(at(['a', EXPLORE_TAB], EXPLORE_TAB), 'gone'), at(['a'], 'a'), '原本那個已經關掉就換旁邊的')
  assert.deepEqual(afterExplore(at(['a', 'b', EXPLORE_TAB], 'b'), 'a'), at(['a', 'b'], 'b'), '在探索時自己點了別的分頁就留在那裡')
})
