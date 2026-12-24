import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { AsnPhonePlus, AsnPhoneTabs } from '../../ui/parts/phone-frame.mjs'
import { TABS, TAB_LABEL } from '../../ui/lib/mobile/mobile.mjs'
import { PAGE_TAB } from '../../ui/lib/mobile/mobile-fourth.mjs'
import {
  deskTabOf, narrowHeadKind, narrowPhoneCur, narrowPhoneDot, narrowPhoneIcon, narrowPhoneIndicator,
  narrowPhoneLabel, narrowPhoneTabs, narrowPlusPick, narrowRosterPlan, phoneTabOf,
} from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { rosterShownGroups } from '../../ui/lib/chat/search.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { catSummary, lookOptions } from '../../ui/lib/settings/settings-cats.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = rel => read(rel).replace(/\/\*[\s\S]*?\*\//g, '')

test('窄版分頁鍵對照手機（#3498 第 2 步）：夥伴與設定換手機鍵，第四格內頁點了回通知格', () => {
  assert.deepEqual(['partners', 'chats', 'settings', 'notice'].map(phoneTabOf), TABS)
  assert.deepEqual(TABS.map(deskTabOf), ['partners', 'chats', 'settings', 'notice'])
  assert.equal(deskTabOf(PAGE_TAB), 'notice')
  assert.deepEqual(narrowPhoneTabs(null), TABS)
  assert.deepEqual(narrowPhoneTabs({ page: { kind: 'guide' } }), ['list', 'chats', 'me', PAGE_TAB])
  assert.equal(narrowPhoneCur('settings', false), 'me')
  assert.equal(narrowPhoneCur('notice', true), PAGE_TAB)
  assert.equal(narrowPhoneLabel(PAGE_TAB, '個人'), '個人')
  assert.equal(narrowPhoneLabel('notice', '個人'), TAB_LABEL.notice)
  assert.equal(narrowPhoneLabel('me', ''), '設定')
  assert.equal(narrowPhoneIcon('list', null, 'devices'), 'partners')
  assert.equal(narrowPhoneIcon('me', null, 'devices'), 'settings')
  assert.equal(narrowPhoneIcon(PAGE_TAB, { kind: 'guide' }, 'devices'), 'guide')
  assert.equal(narrowPhoneIcon(PAGE_TAB, { kind: 'acct' }, 'accounts'), 'accounts')
})

test('窄版分頁紅點與指示條（#3498 第 2 步）：夥伴未讀、通知未讀、有新版，拖動時指示條跟手', () => {
  assert.equal(narrowPhoneDot('list', { chats: 0, partners: true }), true)
  assert.equal(narrowPhoneDot('list', { chats: 2, partners: false }), true)
  assert.equal(narrowPhoneDot('list', { chats: 0, partners: false }), false)
  assert.equal(narrowPhoneDot('chats', { chats: 2, notice: 3 }), false)
  assert.equal(narrowPhoneDot('notice', { notice: 1 }), true)
  assert.equal(narrowPhoneDot(PAGE_TAB, { notice: 1 }), true)
  assert.equal(narrowPhoneDot('me', { update: true }), true)
  assert.equal(narrowPhoneDot('me', { update: false }), false)
  assert.equal(narrowPhoneIndicator(TABS, 'me', { dragging: false, shift: -100, width: 390 }), 2)
  assert.ok(narrowPhoneIndicator(TABS, 'list', { dragging: true, shift: -195, width: 390 }) > 0.4)
  assert.equal(narrowPhoneIndicator(TABS, 'notice', { dragging: true, shift: -390, width: 390 }), 3)
})

test('窄版頁頭與「＋」選擇（#3498 第 2 步）：夥伴、設定、對話各一顆，內頁與通知不重複掛', () => {
  assert.equal(narrowHeadKind({ paneOnly: 'list', fourthViewing: false, isDevice: true, tab: 'chats' }), 'partners')
  assert.equal(narrowHeadKind({ paneOnly: 'list', fourthViewing: false, isDevice: false, tab: 'settings' }), 'settings')
  assert.equal(narrowHeadKind({ paneOnly: 'list', fourthViewing: false, isDevice: false, tab: 'chats' }), 'chats')
  assert.equal(narrowHeadKind({ paneOnly: 'list', fourthViewing: false, isDevice: false, tab: 'notice' }), '')
  assert.equal(narrowHeadKind({ paneOnly: 'list', fourthViewing: true, isDevice: true, tab: 'settings' }), '')
  assert.equal(narrowHeadKind({ paneOnly: 'chat', fourthViewing: false, isDevice: true, tab: 'chats' }), '')
  assert.equal(narrowHeadKind({ paneOnly: '', fourthViewing: false, isDevice: true, tab: 'chats' }), '')
  assert.deepEqual(['create', 'join', 'launch', 'term', ''].map(narrowPlusPick), ['create', 'join', 'launch', '', ''])
})

test('手機框元件補窄版要的接點（#3498 第 2 步）：分頁帶 data-tab，「＋」終端等待紅點與說明', async () => {
  const tabs = mountComponent(AsnPhoneTabs, { tabs: TABS, cur: 'list', labelOf: t => TAB_LABEL[t] })
  try {
    assert.deepEqual(tabs.findAll('button[role="tab"]').map(b => b.getAttribute('data-tab')), TABS)
  } finally { tabs.unmount() }
  const plus = mountComponent(AsnPhonePlus, { open: false, badge: 2 })
  try {
    assert.equal(plus.find('.term-badge').textContent, '2')
    assert.equal(plus.find('button').getAttribute('aria-label'), '新增，2 個終端等你回答')
  } finally { plus.unmount() }
  const plain = mountComponent(AsnPhonePlus, { open: false })
  try {
    assert.ok(!plain.find('.term-badge'))
    assert.equal(plain.find('button').getAttribute('aria-label'), '新增')
  } finally { plain.unmount() }
})

test('窄版換框接線（#3498 第 2 步）：手機分頁列、頁頭、「＋」只在窄版，寬版的「我」與分頁列照舊', () => {
  const html = read('pages/list/list.html')
  const js = read('pages/list/list.js')
  assert.match(html, /<div class="shell" :class="\[\{ merged: ui\.mode === 'merged', 'narrow-frame': paneOnly !== '' \}/)
  assert.match(html, /:data-line-chat="skin === 'line' && paneOnly === 'chat' && narrow\.on \? '' : null"/)
  assert.doesNotMatch(html, /<div id="app" class="win" :/)
  assert.equal((html.match(/<asn-phone-tabs/g) || []).length, 1)
  assert.match(html, /<asn-phone-tabs v-if="paneOnly !== ''" :tabs="phoneTabs" :cur="phoneCur" :indicator="phoneIndicator" :dragging="swipe\.dragging" :label-of="phoneTabLabel" :icon-of="phoneTabIcon" :dot-of="phoneTabDot" @pick="pickPhoneTab"><\/asn-phone-tabs>/)
  assert.match(html, /<asn-phone-head v-if="paneOnly !== ''" :avatar="meAv"/)
  assert.match(js, /watch\(\[paneOnly, narrowHead\], \(\) => \{ plusOpen\.value = false \}\)/)
  assert.doesNotMatch(js, /narrowHeadSub[^\n]*me\.nick/, '窄版標題已是設備名，副標不重複暱稱')
  assert.match(html, /<asn-phone-plus :open="plusOpen" :badge="termWaitCount" @toggle="plusOpen = !plusOpen" @close="plusOpen = false" @pick="pickPlus"><\/asn-phone-plus>/)
  assert.match(html, /<asn-phone-head v-if="paneOnly !== ''" :avatar="meAv"[^>]*title="設定"/)
  assert.match(html, /<asn-phone-head v-if="paneOnly !== ''" title="對話"><\/asn-phone-head>/)
  assert.match(html, /<div class="me" v-if="paneOnly === ''">/)
  assert.match(html, /<nav class="top-tabs" role="tablist" aria-label="大分頁" v-if="paneOnly === ''">/)
  assert.equal((html.match(/<button class="search-plus" type="button" v-if="paneOnly === ''"/g) || []).length, 2)
  assert.doesNotMatch(html, /class="nf-head"|class="nf-back"/)
  assert.match(js, /const phoneTabDot = t => narrowPhoneDot\(t, \{ chats: chatsUnreadN\.value, partners: partnersUnread\.value, notice: noticeUnreadN\.value \+ Number\(launchUnseen\.st\.unseen\), update: upd\.phase === 'available' \|\| playNew\(\) \}\)/)
  assert.match(js, /if \(pick === 'create'\) groupFlow\.openCreate\(\); else if \(pick === 'join'\) groupFlow\.openJoin\(\); else if \(pick === 'launch'\) openPartnerDlg\(\)/)
  assert.match(js, /extraPhoneCss: \(\) => paneOnly\.value !== ''/)
  for (const name of ['asn-phone-tabs', 'asn-phone-head', 'asn-phone-plus']) assert.ok(js.includes(`app.component('${name}'`), name)
})

test('窄版內頁頁頭（#3498 第 2 步）：條件掛在元件上，預設插槽不放帶 v-if 的節點蓋掉標題', () => {
  const html = read('pages/list/list.html')
  const host = html.slice(html.indexOf('<section class="nf-host"'), html.indexOf('</section>', html.indexOf('<section class="nf-host"')))
  assert.match(host, /<asn-phone-head v-if="fourthHead" chat back @back="fourthBack"><asn-page-head :head="fourthHead"><\/asn-page-head><\/asn-phone-head>/)
  assert.match(host, /<asn-phone-head v-else chat back :title="fourthTitle" :sub="fourthPage && fourthPage\.kind === 'guide' && !narrowSet\.guideOpen \? GUIDE_ENTRY_SUB : ''" @back="fourthBack"><\/asn-phone-head>/)
  assert.doesNotMatch(host, /<asn-phone-head[^>]*>\s*<[^>]*v-if=/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /const fourthTitle = computed\(\(\) => narrowPageTitle\(narrowFourthSt\.fourth\?\.page, \{ acctTab: narrowSetSt\.acctTab \}\)\)/)
})

test('窄版視窗鈕在框外（#3498 第 2 步）：手機框內不放視窗鈕，標題列由外層包、頁頭不留位', () => {
  const shell = css('parts/style-shell.css')
  assert.match(shell, /\.win:has\(> \.shell\.narrow-frame\)\{padding:0\}/)
  assert.match(shell, /\.shell\.narrow-frame \.ad-new\{left:-14px\}/)
  assert.match(shell, /html\.frame-native \.titlebar,html\.frame-native \.rz\{display:none\}/)
  for (const rel of ['parts/style-shell.css', 'themes/shared/skin-common.css', 'themes/modern/modern.css', 'themes/line/line.css']) {
    assert.doesNotMatch(css(rel), /narrow-frame[^}]*\.titlebar/, rel + ' 不得把外層標題列疊進手機框')
    assert.doesNotMatch(css(rel), /narrow-frame[^}]*padding-right:118px/, rel + ' 頁頭不得為視窗鈕留位')
  }
  assert.doesNotMatch(read('parts/phone-frame.mjs'), /data-tauri-drag-region/, '手機框元件不放電腦拖曳屬性，拖曳由外層標題列包')
  assert.doesNotMatch(read('pages/list/list.html'), /<asn-phone-chat-head data-tauri-drag-region/)
  const html = read('pages/list/list.html')
  assert.ok(html.indexOf('<header class="titlebar"') < html.indexOf('<div class="shell"'), '標題列是手機框的外層、排在框前面')
  assert.match(html, /<header class="titlebar" data-tauri-drag-region>/)
  assert.match(html, /<nav class="rail" ref="rail" role="tablist" aria-label="設備頁籤" v-if="paneOnly === '' && isDevice && skin !== 'line' && dimTab !== 'none'">/, '左邊設備小頁籤只在寬版，窄版跟手機一樣沒有')
  assert.match(shell, /#app\.win \.shell\.narrow-frame \.list \.g-head\{font-size:var\(--fs-4\);font-weight:700;min-height:44px;padding:0 var\(--sp-3\)\}/, '窄版分組標題是粗體大字')
  assert.match(css('themes/base/style.css'), /#app\.win \.shell\.narrow-frame \.list \.g-head\{color:var\(--title-fg\)\}/, '分組標題的字色用標題色')
})

test('窄版對話頁頭不被視窗鈕疊住（#3498 第 2 步）：探測量框內無視窗鈕、頁頭按鈕矩形與外層視窗鈕不相交', () => {
  assert.match(css('themes/modern/modern.css'), /:root\[data-skin="modern"\] \.m-plate-head > \.m-head-more\{display:none\}/)
  const probe = fs.readFileSync(new URL('../smoke/probes/narrowChatMount.mjs', import.meta.url), 'utf8')
  assert.match(probe, /\.shell\.narrow-frame'\)\?\.querySelector\('\.titlebar, \.t-btns, \.tb'\)/)
  assert.match(probe, /querySelectorAll\('\.win > \.titlebar \.tb'\)/)
  assert.match(probe, /r\.left < w\.right && w\.left < r\.right && r\.top < w\.bottom && w\.top < r\.bottom/)
  assert.match(probe, /const SKINS = \[\['aero', \{\}\], \['modern', \{ skin: 'modern' \}\], \['line', \{ skin: 'line', lineMsgs: true \}\]\]/)
  assert.match(probe, /窄版對話底部用量列不見了/, '探測量用量列三套外觀都在')
  assert.match(probe, /開回用量列後對話底部用量列沒有回來/, '探測關掉用量列後要開回來，截圖才不會少一列')
  const shellProbe = fs.readFileSync(new URL('../smoke/probes/phoneShell.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(shellProbe, /rtab\[data-dev=/, '手機外殼探測不再找左邊設備頁籤')
  assert.match(shellProbe, /左邊還畫著設備頁籤直欄/, '探測斷言左直欄不在')
  assert.match(shellProbe, /名單沒有別台電腦（M1）那一組/, '探測量 M1 組直接列名單')
  const width = fs.readFileSync(new URL('../smoke/probes/width390.mjs', import.meta.url), 'utf8')
  assert.match(width, /shellEl\.querySelector\('\.titlebar, \.t-btns, \.tb'\)/)
  assert.match(width, /tr\.bottom > sr\.top \+ 2/)
})

test('窄版名單列全部設備（#3498 第 2 步）：三套外觀不照選到設備篩、分組照手機依設備，寬版照舊', () => {
  const friends = [
    { id: 'Q/demo', node: 'Q', device: '辦公室', nick: 'demo', status: 'online' },
    { id: 'R/阿明', node: 'R', device: '書房電腦', nick: '阿明', status: 'online' },
  ]
  for (const skin of ['aero', 'modern', 'line']) {
    const plan = narrowRosterPlan({ narrow: true, skin, tabDim: 'device', groupDim: 'status', tab: 'R' })
    assert.deepEqual(plan, { flat: true, tabKey: null, groupDim: 'device' }, skin)
    const groups = rosterShownGroups(friends, { tabDim: 'device', ...plan, selfNode: 'Q', selfName: '辦公室', query: '', plainText: s => s })
    assert.deepEqual(groups.map(g => [g.label, g.items.map(f => f.nick)]), [['辦公室', ['demo']], ['書房電腦', ['阿明']]], skin + ' 390 寬同時看得到兩台的夥伴')
  }
  assert.deepEqual(narrowRosterPlan({ narrow: false, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: 'R' }), { flat: false, tabKey: 'R', groupDim: 'status' }, '拉寬回寬版直欄與原本選的設備照舊')
  assert.deepEqual(narrowRosterPlan({ narrow: false, skin: 'line', tabDim: 'device', groupDim: 'status', tab: 'R' }), { flat: true, tabKey: null, groupDim: 'status' }, '寬版 LINE 照舊不分頁、分組不變')
  const prefs = read('pages/list/use-tabs-prefs.mjs')
  assert.match(prefs, /narrowRosterPlan\(\{ narrow: isNarrow\(\{ mode: ui\.mode, width: win\.width \}\), skin: skin\.value, tabDim: dims\.tabDim, groupDim: dims\.groupDim, groupPicked: dims\.groupPicked, tab: tab\.value, only: keepOnlyView\(onlyView\.value, onlyOptions\.value\) \}\)/)
  assert.match(prefs, /launchPending\.value\.filter\(p => !tabKey \|\|/, '開啟中注入用同一個 tabKey 判斷')
})

test('窄版搜尋框對齊手機（#3498 第 2 步）：簡單圓角框、框內右邊放大鏡鈕不顯示，LINE 留左邊放大鏡', () => {
  const shell = css('parts/style-shell.css')
  assert.match(shell, /#app\.win \.shell\.narrow-frame \.search\{padding:var\(--sp-2\)\}/)
  assert.match(shell, /#app\.win \.shell\.narrow-frame \.search input\{min-height:44px;border-radius:22px;padding-top:0;padding-bottom:0;padding-left:var\(--sp-4\);padding-right:var\(--sp-4\)\}/)
  assert.match(shell, /#app\.win \.shell\.narrow-frame \.search-in\{display:none\}/)
  assert.match(shell, /:root\[data-skin="line"\] #app\.win \.shell\.narrow-frame \.search input\{border-radius:999px;padding-left:38px\}/)
})

test('窄版外觀設定跟寬版同一份名單區塊：分頁依照列（決定「只看」），清新外觀照舊藏；分組依照列（#3498、#3301）：拉寬照舊、存檔值不動', () => {
  const st = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'engine', groupDim: 'status' }
  for (const skin of ['aero', 'modern', 'line']) {
    const tabShown = skin !== 'line'
    const narrow = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin, values: { ...st, skin }, layout: 'stack' })
    try {
      if (tabShown) assert.equal(narrow.find('.asn-segmented[aria-label="分頁依"] .asn-seg[aria-checked="true"]').getAttribute('data-value'), 'engine', skin + ' 窄版也列分頁依，亮存的值')
      else assertNoEl(narrow, '.asn-segmented[aria-label="分頁依"]', skin + ' 清新外觀沒有分頁依')
      assert.equal(narrow.find('.asn-segmented[aria-label="分組依"] .asn-seg[aria-checked="true"]').getAttribute('data-value'), 'device', skin + ' 窄版沒選過分組依就是設備')
      assert.equal(narrow.find('.asn-segmented[aria-label="分組依"] .asn-seg[data-value="engine"]').disabled, false, skin + ' 窄版沒有左欄，分組依不受分頁依限制')
    } finally { narrow.unmount() }
    assert.equal(lookOptions(skin).includes('tabDim'), tabShown, skin)
    assert.ok(lookOptions(skin).includes('groupDim'), skin)
    assert.equal(/分頁依廠商/.test(catSummary('look', { ...st, skin }, { narrow: true })), tabShown, skin + ' 窄版摘要跟寬版一樣列分頁依')
    assert.match(catSummary('look', { ...st, skin }, { narrow: true }), /分組依設備/, skin + ' 窄版摘要寫實際用的分組依')
  }
  const wide = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', values: { ...st, skin: 'aero' }, layout: 'split' })
  try {
    assert.equal(wide.find('.asn-segmented[aria-label="分頁依"] .asn-seg[aria-checked="true"]').getAttribute('data-value'), 'engine', '拉寬後分頁依照舊、原值保留')
    assert.equal(wide.find('.asn-segmented[aria-label="分組依"] .asn-seg[aria-checked="true"]').getAttribute('data-value'), 'status', '拉寬後分組依照舊、原值保留')
  } finally { wide.unmount() }
  assert.match(catSummary('look', { ...st, skin: 'aero' }), /分頁依廠商、分組依活躍度/, '寬版摘要照舊')
  assert.match(read('pages/list/use-devices-voice.mjs'), /\{ narrow: isNarrow\(\{ mode: ui\.mode, width: win\.width \}\)/, '摘要接窄版判斷、拉寬自動回來')
  assert.doesNotMatch(fs.readFileSync(new URL('../smoke/smoke-set-narrow.mjs', import.meta.url), 'utf8'), /「分頁依」選單與摘要都不該出現/, '窄版設定探測不再把分頁依當成錯')
})
