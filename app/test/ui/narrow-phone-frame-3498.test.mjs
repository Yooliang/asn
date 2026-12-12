import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnPhonePlus, AsnPhoneTabs } from '../../ui/parts/phone-frame.mjs'
import { TABS, TAB_LABEL } from '../../ui/lib/mobile/mobile.mjs'
import { PAGE_TAB } from '../../ui/lib/mobile/mobile-fourth.mjs'
import {
  deskTabOf, narrowHeadKind, narrowPhoneCur, narrowPhoneDot, narrowPhoneIcon, narrowPhoneIndicator,
  narrowPhoneLabel, narrowPhoneTabs, narrowPlusPick, phoneTabOf,
} from '../../ui/lib/roster/narrow-phone-frame.mjs'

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
  assert.match(html, /<asn-phone-head v-if="narrowHead === 'partners'" :avatar="meAv" :avatar-class="'st-' \+ me\.status" :title="selfDeviceName" :sub="narrowHeadSub" @avatar="pickTop\('settings'\)">/)
  assert.match(html, /<asn-phone-plus :open="plusOpen" :badge="termWaitCount" @toggle="plusOpen = !plusOpen" @close="plusOpen = false" @pick="pickPlus"><\/asn-phone-plus>/)
  assert.match(html, /<asn-phone-head v-else-if="narrowHead === 'settings'" :avatar="meAv" :avatar-class="'st-' \+ me\.status" title="設定" @avatar="pickTop\('settings'\)"><\/asn-phone-head>/)
  assert.match(html, /<asn-phone-head v-else-if="narrowHead === 'chats'" title="對話"><\/asn-phone-head>/)
  assert.match(html, /<div class="me" v-if="paneOnly === ''">/)
  assert.match(html, /<nav class="top-tabs" role="tablist" aria-label="大分頁" v-if="paneOnly === ''">/)
  assert.equal((html.match(/<button class="search-plus" type="button" v-if="paneOnly === ''"/g) || []).length, 2)
  assert.doesNotMatch(html, /class="nf-head"|class="nf-back"/)
  assert.match(js, /const phoneTabDot = t => narrowPhoneDot\(t, \{ chats: chatsUnreadN\.value, partners: partnersUnread\.value, notice: noticeUnreadN\.value, update: upd\.phase === 'available' \}\)/)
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

test('窄版視窗鈕與拖曳（#3498 第 2 步）：藏電腦標題列、鈕在頁頭列右上角、頁頭空白可拖、原生框不動', () => {
  const shell = css('parts/style-shell.css')
  assert.match(shell, /\.win:has\(> \.shell\.narrow-frame\)\{padding:0\}/)
  assert.match(shell, /\.win:has\(> \.shell\.narrow-frame\) > \.titlebar\{position:absolute;top:32px;right:6px;height:60px/)
  assert.match(shell, /> \.titlebar \.t-icon,\.win:has\(> \.shell\.narrow-frame\) > \.titlebar \.t-text\{display:none\}/)
  assert.match(shell, /\.shell\.narrow-frame \.m-head,\.shell\.narrow-frame\.only-chat \.chat-area \.m-head\.m-chathead\.m-plate-head\{padding-right:118px\}/)
  assert.match(shell, /\.shell\.narrow-frame \.m-head-tx\{pointer-events:none\}/)
  assert.match(shell, /\.shell\.narrow-frame \.ad-new\{left:-14px\}/)
  assert.match(shell, /html\.frame-native \.titlebar,html\.frame-native \.rz\{display:none\}/)
  assert.match(shell, /html\.frame-native \.shell\.narrow-frame \.m-head,html\.frame-native \.shell\.narrow-frame\.only-chat \.chat-area \.m-head\.m-chathead\.m-plate-head\{padding-right:10px\}/)
  assert.doesNotMatch(shell, /> \.titlebar\{[^}]*display:/)
  assert.match(css('themes/shared/skin-common.css'), /:root\[data-skin="modern"\] \.win:has\(> \.shell\.narrow-frame\) > \.titlebar\{top:40px\}/)
  assert.match(css('themes/line/line.css'), /:root\[data-skin="line"\] \.win:has\(> \.shell\.narrow-frame\) > \.titlebar\{top:0\}/)
  assert.match(read('parts/phone-frame.mjs'), /<header class="m-head" :class="\{ 'm-chathead': chat \}" data-tauri-drag-region>/)
  assert.match(read('pages/list/list.html'), /<narrow-chat-head data-tauri-drag-region :view="narrow\.head"/)
})

test('窄版對話頁頭右邊留位贏過三套外觀（#3498 第 2 步）：留位規則權重高於每條設頁頭 padding 的外觀規則，探測量矩形不相交', () => {
  const spec = sel => {
    const s = sel.replace(/:(?:has|not|is)\(/g, '(').replace(/\[[^\]]*\]/g, '[]')
    return [(s.match(/#[\w-]+/g) ?? []).length, (s.match(/\.[\w-]+|\[\]|:(?!:)[\w-]+/g) ?? []).length, (s.match(/(^|[\s>+~(,])[a-zA-Z][\w-]*/g) ?? []).length]
  }
  const heavier = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  const paddingRules = text => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /(^|;)\s*padding(-right)?\s*:/.test(body))
    .flatMap(([, sels, body]) => sels.split(',').map(sel => ({ sel: sel.trim(), body })))
  const shell = css('parts/style-shell.css')
  const reserve = paddingRules(shell).filter(r => r.body.includes('padding-right:118px'))
  const native = paddingRules(shell).filter(r => r.body.includes('padding-right:10px'))
  assert.equal(reserve.length, 2)
  assert.equal(native.length, 2)
  const chatReserve = reserve.find(r => r.sel.includes('.m-plate-head'))
  const chatNative = native.find(r => r.sel.includes('.m-plate-head'))
  assert.ok(chatReserve && chatNative)
  assert.ok(heavier(spec(chatNative.sel), spec(chatReserve.sel)) > 0, '原生框收回留位的規則要贏過留位規則')
  const skins = ['themes/base/mobile.css', 'themes/shared/skin-common.css', 'themes/modern/modern.css', 'themes/line/line.css']
  const competing = skins.flatMap(rel => paddingRules(css(rel)))
    .filter(r => /\.m-plate-head\b/.test(r.sel) || /\.m-head(?![\w-])/.test(r.sel))
  assert.ok(competing.length >= 4, `要量到三套外觀的頁頭 padding 規則，實際 ${competing.length} 條`)
  for (const r of competing) assert.ok(heavier(spec(chatReserve.sel), spec(r.sel)) > 0, `留位規則要贏過 ${r.sel}（${spec(r.sel)}）`)
  assert.match(css('themes/modern/modern.css'), /:root\[data-skin="modern"\] \.m-plate-head > \.m-head-more\{display:none\}/)
  const probe = fs.readFileSync(new URL('../smoke/probes/narrowChatMount.mjs', import.meta.url), 'utf8')
  assert.match(probe, /querySelectorAll\('\.titlebar \.tb'\)/)
  assert.match(probe, /r\.left < w\.right && w\.left < r\.right && r\.top < w\.bottom && w\.top < r\.bottom/)
  assert.match(probe, /const SKINS = \[\['aero', \{\}\], \['modern', \{ skin: 'modern' \}\], \['line', \{ skin: 'line', lineMsgs: true \}\]\]/)
})
