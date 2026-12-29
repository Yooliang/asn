// 電腦版左側「通知」頁籤（方案 A）：分類只看 kind、清單排序與未讀、名單不再出現通知、通知內容一律純文字、舊存檔的通知分頁不還原
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FIXED_TABS, TOP_TABS } from '../../ui/lib/roster/tabs.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import {
  NOTICE_CATS, NOTICE_CAT_ALL, NOTICE_CAT_ICON, NOTICE_CAT_LABEL, NOTICE_ID, NOTICE_TAB,
  filterNoticeRows, noticeCategory, noticeLines, noticeRest, noticeRows, noticeTime, noticeUnreadCount, withoutNoticeItems, withoutNoticeTabs,
} from '../../ui/lib/notice/notice.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const UI = new URL('../../ui/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, UI), 'utf8')

test('noticeCategory：只看 kind；卡住／登入／額度／安全，其餘與沒有 kind 歸其他', () => {
  const want = {
    'notice:inbox_watch': 'stuck', 'notice:waiting': 'stuck', 'notice:waiting_login': 'login', 'notice:mux_down': 'stuck', 'notice:mux_blind': 'stuck', 'notice:misroute': 'stuck', 'notice:app_crash': 'stuck',
    'notice:login': 'login', 'notice:subscription': 'login',
    'notice:quota': 'quota',
    'notice:view': 'security', 'notice:term_view': 'security', 'notice:device_key': 'security', 'notice:node_mismatch': 'security',
    'notice:bridge': 'other', 'notice:me': 'other', 'notice:': 'other', 'notice:toString': 'other', 'notice:__proto__': 'other',
  }
  for (const [k, c] of Object.entries(want)) assert.equal(noticeCategory(k), c, k)
  for (const k of [undefined, null, '', 'login', 'quota', 3, {}, 'chat:login']) assert.equal(noticeCategory(k), 'other', String(k))
})

test('分類標籤：全部／卡住／登入／額度／安全／交接／其他，每個分類都有圖示', () => {
  assert.deepEqual(NOTICE_CATS.map(c => c.label), ['全部', '卡住', '登入', '額度', '安全', '交接', '其他'])
  assert.equal(NOTICE_CATS[0].key, NOTICE_CAT_ALL)
  for (const c of NOTICE_CATS.slice(1)) { assert.equal(NOTICE_CAT_LABEL[c.key], c.label); assert.equal(typeof NOTICE_CAT_ICON[c.key], 'string') }
})

test('#3044 壓縮與交接的通知歸「交接」，不再混在「卡住」裡（信文照後台 asn_relay_compact_notice 組的格式）', () => {
  const log = [
    { k: 'them', id: 'wait', kind: 'notice:waiting', t: 1, text: '工作機：夥伴「demo」在等你回答' },
    { k: 'them', id: 'auto', kind: 'notice:compact', t: 2, text: '工作機：asn佩 壓縮 1 次，已自動交接\n「asn佩」這次開窗後已壓縮 1 次，額度還夠，已經交給新視窗接手。' },
    { k: 'them', id: 'ask', kind: 'notice:compact', t: 3, text: '工作機：asn佩 壓縮 2 次，請交接\n「asn佩」這次開窗後已壓縮 2 次，讀不到額度，沒有自動交接。' },
    { k: 'them', id: 'fail', kind: 'notice:compact', t: 4, text: '工作機：asn佩 壓縮 3 次，自動交接沒成功\n這次自動交接沒成功。之後用量再快滿時，我會再叫它交接一次。' },
  ]
  const rows = noticeRows(log)
  assert.deepEqual(filterNoticeRows(rows, 'handoff').map(r => r.key), ['fail', 'ask', 'auto'])
  assert.deepEqual(filterNoticeRows(rows, 'stuck').map(r => r.key), ['wait'])
  assert.equal(NOTICE_CAT_LABEL.handoff, '交接')
})

test('#3062 換班接手在等子代理的通知也歸「交接」（信文照後台 asn_relay_waiting_notice 組的格式）', () => {
  const rows = noticeRows([
    { k: 'them', id: 'wait', kind: 'notice:waiting', t: 1, text: '工作機：夥伴「demo」在等你回答' },
    { k: 'them', id: 'hand', kind: 'notice:handoff_wait', t: 2, text: '工作機：夥伴「asn佩」換班接手在等 3 個子代理做完，已經等了 25 分鐘。子代理可能卡在確認框；要放行，可以到那台的工作管理員按『關閉視窗』，或回它的視窗處理確認框。' },
  ])
  assert.deepEqual(filterNoticeRows(rows, 'handoff').map(r => r.key), ['hand'])
  assert.deepEqual(filterNoticeRows(rows, 'stuck').map(r => r.key), ['wait'])
})

test('#3044 清單上方沒有「通知（數字）」標題；「全部標為已讀」排在分類列最後面', () => {
  const html = read('pages/list/list.html'), css = styleCss()
  const list = html.slice(html.indexOf('<asn-notice-feed-list v-if="tab === \'notice\''), html.indexOf('<div class="c-foot">'))
  assert.ok(list.length > 100, '通知清單找得到')
  assert.ok(!/nt-head|nt-title|\{\{ noticeUnreadN \}\}/.test(list), '清單裡不再有標題與標題旁的未讀數（數字只留在上方分頁）')
  assert.match(list, /<asn-notice-feed-list [^>]*:cats="NOTICE_CATS"[^>]*:unread-count="noticeUnreadN"[\s\S]*?@mark-all="markAllNotices"/, '分類列與按鈕交給共用元件')
  const feed = read('parts/notice-feed-list.mjs')
  assert.match(feed, /<div class="nt-chips"[^>]*>\s*<div class="nt-pill">\s*<button v-for="c in cats"[^\n]*<\/button>\s*<\/div>\s*<asn-button v-if="!headOnly" class="nt-all" :disabled="!unreadCount" @click="\$emit\('markAll'\)">全部標為已讀<\/asn-button>\s*<\/div>/, '按鈕在分類列裡、排在所有分類鈕之後')
  assert.match(css, /\.nt-chips \.nt-all\{[^}]*margin-left:auto/, '按鈕靠右')
  assert.match(css, /\.nt-pill\{[^}]*flex:1 1 100%[^}]*min-height:44px[^}]*border-radius:22px\}/, '分類鈕包在一條長藥丸裡，跟搜尋欄一樣高、一樣圓')
  assert.match(css, /\.nt-pill \.nt-chip\{[^}]*flex:1 0 auto[^}]*border-radius:18px/, '分類鈕在藥丸裡等比例撐開、選到的那格也是圓的；不縮到比字窄（縮過字寬字會疊在一起）')
  assert.match(css, /\.nt-pill\{[^}]*overflow-x:auto/, '清單欄再窄也不撐出去：放不下就在藥丸內捲動')
  assert.doesNotMatch(css.match(/\.nt-pill \.nt-chip\{[^}]*\}/)[0], /min-width/, '不設 min-width:0：格子不准縮到比字窄')
  assert.match(css, /\.nt-pill \.nt-chip\{[^}]*font-size:var\(--fs-2\)/, '字級用 token，260 寬的清單欄放得下七格')
  assert.ok(!/\.nt-head|\.nt-title/.test(css), '拿掉的標題樣式不留著')
})

test('noticeLines：第一個非空行是標題、第二個是摘要', () => {
  assert.deepEqual(noticeLines('\n標題\n\n摘要\n第三行'), { title: '標題', summary: '摘要' })
  assert.deepEqual(noticeLines('只有一行'), { title: '只有一行', summary: '' })
  assert.deepEqual(noticeLines(null), { title: '', summary: '' })
})

test('noticeRows：新的在前、只取收到的通知；最新 N 則未讀，看過的不算；分類篩選', () => {
  const log = [
    { k: 'them', id: 'a', text: '舊的\n摘要一', t: 1, kind: 'notice:login' },
    { k: 'sys', text: '系統行', t: 2 },
    { k: 'them', id: 'b', text: '中間', t: 3, kind: 'notice:quota', dev: '辦公室' },
    { k: 'them', text: '沒有 id 也沒有 kind', t: 4 },
  ]
  const rows = noticeRows(log, { unread: 2 })
  assert.deepEqual(rows.map(r => r.title), ['沒有 id 也沒有 kind', '中間', '舊的'])
  assert.deepEqual(rows.map(r => r.cat), ['other', 'quota', 'login'])
  assert.deepEqual(rows.map(r => r.unread), [true, true, false])
  assert.equal(rows[1].dev, '辦公室')
  assert.equal(rows[2].summary, '摘要一')
  assert.equal(noticeUnreadCount(rows), 2)
  const seen = log.map(m => (m.id === 'b' ? { ...m, seen: true } : m))
  assert.deepEqual(noticeRows(seen, { unread: 2 }).map(r => r.unread), [true, false, true], '看過的跳過，數到還沒看的那兩則')
  assert.deepEqual(filterNoticeRows(rows, 'quota').map(r => r.key), ['b'])
  assert.equal(filterNoticeRows(rows, NOTICE_CAT_ALL).length, 3)
  assert.equal(filterNoticeRows(rows, '亂寫').length, 3, '認不得的分類當全部')
  assert.deepEqual(noticeRows(null), [])
  assert.deepEqual(noticeRows(log, { unread: -3 }).map(r => r.unread), [false, false, false])
  assert.deepEqual(log.map(m => m.t), [1, 2, 3, 4], '不改傳入的記錄（順序不變）')
})

test('noticeRest：去掉標題那一行、保留其餘換行；hideDev 不顯示的設備名', () => {
  assert.equal(noticeRest('標題\n第二行\n\n第三行'), '第二行\n\n第三行')
  assert.equal(noticeRest('\n  標題\r\n第二行'), '第二行')
  assert.equal(noticeRest('只有標題'), '')
  assert.equal(noticeRest(undefined), '')
  const log = [{ k: 'them', id: 'a', text: 'x', t: 1, dev: '未命名設備' }, { k: 'them', id: 'b', text: 'y', t: 2, dev: '辦公室' }]
  assert.deepEqual(noticeRows(log, { hideDev: ['未命名設備'] }).map(r => r.dev), ['辦公室', ''])
})

test('noticeTime：今天只寫時:分，其他天加月/日；沒有時間是空字串', () => {
  const now = new Date(2026, 10, 10, 15, 0).getTime()
  assert.equal(noticeTime(new Date(2026, 10, 10, 9, 5).getTime(), now), '09:05')
  assert.equal(noticeTime(new Date(2026, 10, 9, 23, 30).getTime(), now), '11/9 23:30')
  assert.equal(noticeTime(0, now), '')
})

test('withoutNoticeItems：組裡拿掉通知對話；拿掉後才變空的組不列，本來就空的組照留', () => {
  const n = { id: NOTICE_ID, isNotice: true }
  const groups = [
    { key: 'a', items: [n] },
    { key: 'b', items: [{ id: 'P/x' }, n] },
    { key: 'self', items: [] },
  ]
  const out = withoutNoticeItems(groups)
  assert.deepEqual(out.map(g => [g.key, g.items.map(f => f.id)]), [['b', ['P/x']], ['self', []]])
  assert.equal(groups[1].items.length, 2, '不改傳入的組')
  assert.deepEqual(withoutNoticeItems(null), [])
})

test('withoutNoticeTabs：拿掉通知對話與通知內容分頁，其他照順序', () => {
  assert.deepEqual(withoutNoticeTabs(['P/a', NOTICE_ID, '@guide', NOTICE_TAB, 'room:g1']), ['P/a', '@guide', 'room:g1'])
  assert.deepEqual(withoutNoticeTabs(null), [])
})

test('守門：大分頁有「通知」（最後一格，和手機一樣，#1429）；名單不再放通知組；通知內容用 {{ }} 不用 v-html', () => {
  assert.deepEqual(TOP_TABS[3], { key: 'notice', label: '通知' })
  assert.ok(FIXED_TABS.some(t => t.key === 'notice'))
  const js = jsSource('ui/pages/list/list.js'), html = read('pages/list/list.html'), css = styleCss()
  assert.ok(!/withNoticeGroup/.test(js), '電腦版名單不再用 withNoticeGroup')
  assert.match(js, /withoutNoticeItems\(rosterShownGroups\(activeFriends\(rows\), o\)\)/, '名單（含搜尋）拿掉通知對話')
  assert.match(js, /archivedFriends\(rows\), \{ \.\.\.o, rooms: \[\] \}\)\.flatMap\(g => g\.items\)\.filter\(f => !isNoticeFriend\(f\)\)/, '已封存組也不放通知')
  const list = html.slice(html.indexOf('<asn-notice-feed-list v-if="tab === \'notice\''), html.indexOf('<div class="c-foot">'))
  const pane = read('parts/notice-detail.mjs')
  for (const [name, part] of [['通知清單', list], ['通知內容', pane]]) {
    assert.ok(part.length > 100, `${name} 找得到`)
    assert.ok(!/v-html/.test(part), `${name} 不能用 v-html`)
  }
  const feed = read('parts/notice-feed-list.mjs')
  assert.ok(!/v-html/.test(feed), '通知列元件不能用 v-html')
  assert.match(feed, /\{\{ r\.title \}\}/)
  assert.match(feed, /\{\{ r\.summary \}\}/)
  assert.match(pane, /\{\{ row\.rest \}\}/)
  assert.match(css, /\.asn-notice-detail \.nt-body\{white-space:pre-wrap/)
})

test('守門：通知不會變成一般對話分頁；存檔與還原都拿掉通知分頁', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /if \(id === NOTICE_ID \|\| id === NOTICE_TAB\) return openNoticeFromChat\(\)/, 'openChat 遇到通知改走通知頁籤')
  assert.match(js, /snapshotSession\(\{ tabs: withoutNoticeTabs\(ui\.tabs\)/, '存檔不存通知分頁')
  assert.match(js, /const saved = withoutNoticeTabs\(r\.tabs\)/, '還原時丟掉舊存檔的通知分頁')
  assert.match(js, /for \(const id of withoutNoticeTabs\(r\.windows\)\) await openChat\(id\)/, '分離模式還原也不自動開通知視窗')
  assert.match(js, /splitTabs\(withoutNoticeTabs\(ui\.tabs\)\)/, '切換視窗模式不帶通知')
  const block = js.slice(js.indexOf('const noticeAll = computed('), js.indexOf('async function openChat(id)'))
  assert.ok(block.length > 200)
  const invokes = [...block.matchAll(/(?:shellApi|windowApi)\.([A-Za-z]+)\(/g)].map(m => m[1])
  assert.deepEqual([...new Set(invokes)].sort(), ['openChat', 'showMain'])
  assert.ok(!/transport\./.test(block), '不呼叫後台')
})

test('「通知」分頁不能固定：右鍵選單不給「固定分頁」，就算叫到也不動', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /const chatTabMenuPanel = computed\(\(\) => isPanelTab\(chatTabMenu\.value\) \|\| chatTabMenu\.value === NOTICE_TAB\)/)
  assert.match(js, /const menuTogglePin = \(\) => runTabMenu\(id => \{ if \(id === NOTICE_TAB\) return;/)
})

test('正在看通知（左邊選著通知頁籤，或右邊開著通知內容）時，新通知不算未讀、不跳提示', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /const noticeOnScreen = \(\) => railTabNow\(\) === 'notice' \|\| \(ui\.mode === 'merged' && ui\.active === NOTICE_TAB && !coveredByList\(\)\)/)
  assert.match(js, /const chatSeenBy = \(mainSeen, chatSeen\) => async \(id, kind\) => \(id === NOTICE_ID && noticeOnScreen\(\) && noticeListed\(\{ kind \}\) \? Boolean\(await mainSeen\(\)\) : chatShown\(/)
  assert.match(js, /const chatWatchedId = chatSeenBy\(\(\) => windowApi\.mainWatched\(\)/)
  assert.match(js, /setRailTabNow\(\(\) => shotTab\.value\)/)
})

