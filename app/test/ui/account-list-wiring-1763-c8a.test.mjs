import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { ROSTER_TEXT, accountDeviceRows, loginLostNotices, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const noMarkupComments = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')
const PANEL = read('ui/lib/settings/settings-panel.mjs'), HTML = read('ui/pages/list/list.html'), LISTJS = read('ui/pages/list/list.js'), NARROW = read('ui/lib/roster/narrow-settings.mjs'), LIST = read('ui/parts/account-list.mjs')
const panel = noMarkupComments(PANEL), lhtml = noMarkupComments(HTML), list = noMarkupComments(LIST)
const has = (src, cls) => new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(src)
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const LIST_CLASSES = ['dv-my', 'dv-my-v', 'dv-vh', 'dv-vicon', 'dv-lostlist', 'dv-accts', 'm-dv-my', 'm-dv-my-v', 'm-dv-vh', 'm-dv-vi', 'm-dv-accts', 'dv-vadd', 'dv-vtoggle', 'dv-vchev', 'dv-vempty', 'm-dv-vadd', 'm-dv-vtoggle', 'm-dv-vchev', 'm-dv-vempty']
const STAY_DESK = ['dv-acctpage', 'dv-acctnotes', 'dv-none']

test('#1763 C8a 鎖：電腦殼（settings-panel.mjs）與手機殼（m.html）不再有帳號清單自己的 class', () => {
  for (const cls of LIST_CLASSES) {
    assert.ok(!has(panel, cls), `settings-panel.mjs 不該再有 ${cls}（搬進 ui/parts/account-list.mjs 了）`)
    assert.ok(!has(lhtml, cls), `list.html 不該再有 ${cls}（搬進 ui/parts/account-list.mjs 了）`)
  }
  for (const cls of ['class="dv-my"', 'class="m-dv-my"', 'class="dv-accts"', 'class="m-dv-accts"', 'class="dv-lostlist"']) {
    assert.ok(!PANEL.includes(cls) && !HTML.includes(cls), `殼的原文不該有 ${cls}`)
  }
})

test('#1763 C8a／#3835：元件逐字用原本的 class（電腦 dv-*、手機 m-dv-*），新增 class 只有加號、手風琴與空狀態那八個', () => {
  for (const cls of LIST_CLASSES) assert.ok(has(list, cls), `元件要有原本的 ${cls}`)
  const used = new Set([...list.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)))
  assert.deepEqual([...used].filter(c => !LIST_CLASSES.includes(c)).sort(), ['m-fine'], '元件沒有清單外的新增 class')
})

test('#1763 C8a 接線：兩個殼各只剩一個 <asn-account-list>（含 card 插槽、裡面是帳號卡），元件有註冊', () => {
  assert.equal((panel.match(/<asn-account-list[\s>]/g) ?? []).length, 1)
  assert.equal((lhtml.match(/<asn-account-list[\s>]/g) ?? []).length, 0, '窄版（list.html）不自己掛帳號清單，走 settings-panel 那一個')
  assert.match(panel, /<asn-account-list v-if="st\.myAccounts && acctView\.value !== 'wall'" :layout="accountLayout"/)
  assert.match(panel, /<\/asn-account-list>\s*<asn-quota-wall v-else-if="st\.myAccounts"[^\n]*><\/asn-quota-wall>\s*<small class="dv-none" v-else>\{\{ caps\.accountRoster \? ROSTER_TEXT\.noList : WEB_LOCK_TEXT\.accounts \}\}<\/small>/)
  assert.match(panel, /:vendors="st\.myAccounts\.vendors"/)
  assert.match(panel, /:notices="loginNotices"/)
  assert.match(panel, /<asn-account-list[\s\S]*?<template #card="\{ vendor: v, acct: a \}">\s*<asn-account-card /)
  assert.match(HTML, /<settings-panel v-if="narrowSet\.panel" v-bind="narrowSet\.panel"/)
  assert.match(NARROW, /export const NARROW_PANEL_LAYOUT = 'stack'/)
  assert.match(NARROW, /layout: panelLayoutFor\(catKey, phone\)/)
  assert.match(PANEL, /const accountLayout = panelLayout/)
  assert.match(PANEL, /import \{ AsnAccountList \} from '\.\.\/\.\.\/parts\/account-list\.mjs'/)
  assert.match(PANEL, /components: \{[^}]*\bAsnAccountList\b/)
  assert.match(LISTJS, /app\.component\('settings-panel', SettingsPanel\)/)
})

test('#1763 C8a 沒搬的仍在殼裡：登入狀態與沒帳號提示在電腦殼；還沒登入 Codex 的那一列在手機殼、放在元件預設插槽裡；處理函式與資料一行沒動', () => {
  for (const cls of STAY_DESK) assert.ok(has(panel, cls), `settings-panel.mjs 還要有 ${cls}`)
  const deskList = /<asn-account-list[\s\S]*?<\/asn-account-list>/.exec(panel)[0]
  assert.ok(!deskList.includes('dv-acctnotes'), '電腦上方的登入狀態在元件外面')
  for (const fn of ['loginNotices', 'devRows', 'pickMenu', 'pressDev', 'loginLostOf', 'rowResult', 'reloginHere', 'pressShareYes']) assert.ok(panel.includes(fn), `settings-panel.mjs 還在用 ${fn}`)
  assert.ok(!/vendorIcon/.test(panel), '殼裡沒有只為這一塊留下的廠牌圖示接線')
})

const NOW = Date.parse('2026-12-06T12:00:00Z')
const iso = ms => new Date(ms).toISOString()
const NODE_H = 'aaaaaaaa-0000-4000-8000-000000000001', NODE_W = 'bbbbbbbb-0000-4000-8000-000000000002'
const label = n => ({ [NODE_H]: '家用機', [NODE_W]: '工作機' }[n] ?? '')
const rosterEntry = (vendor, account, currentNode) => ({ vendor, account, plan: 'pro', windows: [], seen_at: iso(NOW - 3600_000), seen_node: NODE_H, nodes: [NODE_H, NODE_W].map(n => ({ node: n, current: n === currentNode, reported_at: iso(NOW - 3600_000) })) })
const MY = () => rosterView({ now: iso(NOW), accounts: [rosterEntry('claude', 'one@x.test', NODE_H), rosterEntry('claude', 'two@x.test', NODE_W), rosterEntry('codex', 'c@x.test', NODE_H)] }, { nodeLabel: label, now: NOW })
const vend = (accounts, key = 'claude', name = 'Claude') => ({ key, label: name, account: '', reported: true, extra: '', accounts, switchable: true, switchHint: '' })
const dev = (key, self, accounts) => ({ key, label: label(key), self, kind: '電腦', online: true, onlineText: '在線', reportedText: '', empty: '', hidden: false, removed: false, vendors: [vend(accounts)] })
const DEVICES = () => [dev(NODE_H, true, [{ email: 'one@x.test', plan: 'pro', current: true }, { email: 'two@x.test', plan: 'pro', current: false }]), dev(NODE_W, false, [{ email: 'one@x.test', plan: 'pro', current: false }, { email: 'two@x.test', plan: 'pro', current: true }])]
const ACCT = { list: [], current: null, busy: false, msg: '', allowSwitch: true }
const READERS = (over = {}) => ({ grok: false, agy: false, busy: false, msg: '', confirm: '', code: null, extra: false, extraDirs: [], minimaxSupported: false, ...over })
const mountDesk = st => mountComponent(SettingsPanel, { st: { devices: DEVICES(), accounts: ACCT, ...st }, catKey: 'accounts', meAv: '' })

test('電腦殼（真的掛載）：帳號頁的「我的帳號」整塊是元件畫的 section.dv-my，帳號卡由 card 插槽接上；上方登入狀態在元件外面', async () => {
  const m = mountDesk({ myAccounts: MY(), quotaReaders: READERS({ grok: true }) })
  try {
    await settle(m)
    const page = m.find('.dv-acctpage')
    const sec = m.find('section.dv-my')
    assert.ok(sec && sec.parentElement === page, '元件就是帳號頁底下的 section.dv-my，不多包一層')
    assert.equal(sec.getAttribute('aria-label'), '我的帳號')
    assert.deepEqual(m.findAll('.dv-my-v').map(s => s.getAttribute('data-vendor')), ['claude', 'codex', 'gemini', 'grok', 'minimax', 'muse'], '#3835 六家廠商框永遠顯示')
    assert.deepEqual(m.findAll('.dv-accts > .asn-acct').map(c => c.getAttribute('data-acct-card')), ['claude|one@x.test', 'claude|two@x.test', 'codex|c@x.test'], '三張帳號卡照廠牌與帳號順序放進各自的清單')
    assert.deepEqual(m.findAll('.dv-my-v').map(s => s.querySelectorAll('.dv-accts > .asn-acct').length), [2, 1, 0, 0, 0, 0])
    assert.equal(m.findAll('.dv-acctnotes').length, 1, '上方的登入狀態還在（在元件外面）')
    assert.ok(!sec.contains(m.find('.dv-acctnotes')))
    assertNoEl(m, '.dv-none', '有帳號列表時不寫「讀不到」')
    // 卡片的「⋯」選單（menu 插槽）接上：電腦有額度讀取器時每張卡一個
    assert.equal(m.findAll('.dv-accts .asn-more-btn').length, 3, '三張卡各有一個「⋯」')
  } finally { m.unmount() }
})

test('電腦殼（真的掛載）：沒有帳號列表：整塊不畫，寫「讀不到」提示（有沒有額度讀取器都一樣）；有列表但一個帳號都沒有：六個廠商框空狀態', async () => {
  for (const state of [{ myAccounts: null }, { myAccounts: null, quotaReaders: READERS() }]) {
    const none = mountDesk(state)
    try {
      await settle(none)
      assertNoEl(none, '.dv-my')
      assert.equal(none.find('.dv-none').textContent, ROSTER_TEXT.noList)
    } finally { none.unmount() }
  }
  const empty = mountDesk({ myAccounts: rosterView({ now: iso(NOW), accounts: [] }, { nodeLabel: label, now: NOW }) })
  try {
    await settle(empty)
    assert.equal(empty.findAll('.dv-my-v').length, 6, '#3835 沒帳號也六框')
    assert.equal(empty.findAll('.dv-vempty').length, 6, '#3835 每框一行空狀態')
    assertNoEl(empty, '.dv-none')
  } finally { empty.unmount() }
})

test('電腦殼（真的掛載）：插槽裡帳號卡的按鈕行為照舊：按「切換」送 row-switch（帶廠牌、帳號、那台設備）', async () => {
  const m = mountDesk({ myAccounts: MY(), quotaReaders: READERS() })
  try {
    await settle(m)
    const card = m.find('[data-acct-card="claude|two@x.test"]')
    assert.ok(card, '前提：找得到帳號 two 的卡')
    const btn = [...card.querySelectorAll('button.dv-devbtn')].find(b => b.textContent.trim() === '切換' && !b.disabled)
    assert.ok(btn, '帳號 two 在家用機不是使用中，有一顆能按的「切換」')
    await m.trigger(btn, 'click'); await settle(m)
    const sent = m.emitted('act').find(e => e[0] === 'row-switch')
    assert.ok(sent, '送出 row-switch')
    assert.equal(sent[1].vendor, 'claude')
    assert.equal(sent[1].email, 'two@x.test')
    assert.equal(sent[1].node, NODE_H)
  } finally { m.unmount() }
})

const mountNarrow = st => mountComponent(SettingsPanel, { st: { devices: DEVICES(), accounts: ACCT, ...st }, catKey: 'accounts', meAv: '', layout: 'stack' })
const loginLostDevices = () => DEVICES().map((d, i) => (i === 0 ? { ...d, vendors: [{ ...d.vendors[0], accounts: d.vendors[0].accounts.map(a => (a.email === 'one@x.test' ? { ...a, loginFailed: true } : a)) }] } : d))

test('手機殼（真的掛載）：m.html 裡真的標籤畫出 section.m-dv-my（role=region），帳號卡走 stack 版面，沒有電腦版面的 class', async () => {
  const m = mountNarrow({ myAccounts: MY() })
  try {
    await settle(m)
    const sec = m.find('section.m-dv-my')
    assert.ok(sec && sec.getAttribute('role') === 'region' && sec.getAttribute('aria-label') === '我的帳號')
    assert.deepEqual(m.findAll('.m-dv-my-v').map(s => s.getAttribute('data-vendor')), ['claude', 'codex', 'gemini', 'grok', 'minimax', 'muse'], '#3835 六家廠商框永遠顯示')
    assert.equal(m.findAll('.m-dv-accts > li.asn-acct.is-stack').length, 3, '三張帳號卡都是手機版面')
    assert.ok(!/(^|[^\w-])dv-(my|vh|accts|lostnotes)/.test(m.container.innerHTML), '沒有電腦版面的 class')
    assertNoEl(m, '.dv-lostlist')
  } finally { m.unmount() }
})

test('手機殼（真的掛載）：登入失效條、還沒登入 Codex 的電腦（預設插槽）都在整塊裡面、廠牌區段之後；按鈕行為照舊', async () => {
  const devices = loginLostDevices()
  const my = MY()
  const notices = loginLostNotices(my.vendors, (key, a) => accountDeviceRows(devices, key, a.account, a.usedOn))
  assert.equal(notices.length, 1, '前提：帳號 one 在家用機登入失效，算得出一條失效條')
  const m = mountNarrow({ devices, myAccounts: my })
  try {
    await settle(m)
    const sec = m.find('section.m-dv-my')
    assert.deepEqual([...m.find('.dv-lostlist').querySelectorAll('.asn-status.k-warn')].map(p => p.textContent.trim()), notices.map(n => n.text))
    const kids = [...sec.children].map(c => c.className)
    assert.deepEqual(kids, ['dv-lostlist', ...Array(6).fill('m-dv-my-v')], '失效條 → 六個廠牌區段')
    const card = m.find('[data-acct-card="claude|two@x.test"]')
    assert.ok(card && sec.contains(card), '前提：找得到帳號 two 的卡，在整塊裡面')
    const btn = [...card.querySelectorAll('button.dv-devbtn')].find(b => b.textContent.trim() === '切換' && !b.disabled)
    assert.ok(btn, '帳號 two 在家用機不是使用中，有一顆能按的「切換」')
    await m.trigger(btn, 'click'); await settle(m)
    const sent = m.emitted('act').find(e => e[0] === 'row-switch')
    assert.ok(sent, '送出 row-switch')
    assert.equal(sent[1].vendor, 'claude')
    assert.equal(sent[1].email, 'two@x.test')
    assert.equal(sent[1].node, NODE_H)
  } finally { m.unmount() }
})

test('手機殼（真的掛載）：帳號一個都沒有時六個廠商框都在、每框空狀態（#3835）', async () => {
  const m = mountNarrow({ myAccounts: rosterView({ now: iso(NOW), accounts: [] }, { nodeLabel: label, now: NOW }) })
  try {
    await settle(m)
    assert.equal(m.findAll('.m-dv-my-v').length, 6)
    assert.equal(m.findAll('.m-dv-vempty').length, 6)
  } finally { m.unmount() }
})
