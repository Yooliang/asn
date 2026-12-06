// 「帳號清單」搬進共用元件 AsnAccountList（#1763 C8a）的殼接線與鎖：
//  ① 舊 class 放不回殼裡：電腦 lib/settings/settings-panel.mjs 與手機 pages/m/m.html 不准再出現帳號清單自己的 class，那些 class 只在元件裡（零差異靠它：元件逐字用原本的 class）。
//  ② 兩個殼都只剩一個 <asn-account-list> 標籤加 card 插槽；元件有註冊；沒搬的東西（帳號頁上方的登入狀態、沒帳號時的提示、還沒登入 Codex 的那一列、各種處理函式與資料）仍在殼。
//  ③ 兩個殼真的掛載：電腦掛 SettingsPanel、手機用 m.html 裡真的那一段標籤，插槽裡的帳號卡接得到原本的資料與按鈕行為。
// 元件本身（版面、插槽位置、各種資料）見 account-list-1763-c8a.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnAccountList } from '../../ui/parts/account-list.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { QUOTA_TEXT, quotaGuideFor } from '../../ui/lib/account/quota-readers.mjs'
import { ROSTER_TEXT, accountDeviceRows, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { LOGIN_TEXT, VENDORS as LOGIN_VENDORS } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
// 頁面原始碼：拿掉 HTML 註解與整行的 // 註解（註解裡提到舊名字不算）
const noMarkupComments = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')
const PANEL = read('ui/lib/settings/settings-panel.mjs'), HTML = read('ui/pages/m/m.html'), MJS = read('ui/pages/m/m.js'), LIST = read('ui/parts/account-list.mjs')
const panel = noMarkupComments(PANEL), mhtml = noMarkupComments(HTML), list = noMarkupComments(LIST)
const has = (src, cls) => new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(src)   // 整個類別名比對（dv-my 不算 m-dv-my、dv-accts 不算 dv-acctpage）
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

// 帳號清單自己的 class：搬進元件之後，只准出現在元件裡
const LIST_CLASSES = ['dv-my', 'dv-my-v', 'dv-vh', 'dv-vicon', 'dv-vq', 'dv-guide', 'dv-lostnotes', 'dv-accts', 'm-dv-my', 'm-dv-my-v', 'm-dv-vh', 'm-dv-vi', 'm-dv-lostnotes', 'm-dv-accts']
// 不屬於這一張、留在殼裡的：電腦帳號頁的版面與上方登入狀態、沒帳號時的提示；手機還沒登入 Codex 的那一列
const STAY_DESK = ['dv-acctpage', 'dv-acctnotes', 'dv-none']
const STAY_PHONE = ['m-dv-logins', 'm-dv-loginrow', 'm-dv-devname']

test('#1763 C8a 鎖：電腦殼（settings-panel.mjs）與手機殼（m.html）不再有帳號清單自己的 class', () => {
  for (const cls of LIST_CLASSES) {
    assert.ok(!has(panel, cls), `settings-panel.mjs 不該再有 ${cls}（搬進 ui/parts/account-list.mjs 了）`)
    assert.ok(!has(mhtml, cls), `m.html 不該再有 ${cls}（搬進 ui/parts/account-list.mjs 了）`)
  }
  // 連註解掉的也不留舊的 class 標記字串（整份原文，含註解）；元件的說明文字可以提 class 名，殼不行
  for (const cls of ['class="dv-my"', 'class="m-dv-my"', 'class="dv-accts"', 'class="m-dv-accts"', 'class="dv-lostnotes"', 'class="m-dv-lostnotes"']) {
    assert.ok(!PANEL.includes(cls) && !HTML.includes(cls), `殼的原文不該有 ${cls}`)
  }
})

test('#1763 C8a 零差異：元件逐字用原本的 class（電腦 dv-*、手機 m-dv-*），沒有新增 class', () => {
  for (const cls of LIST_CLASSES) assert.ok(has(list, cls), `元件要有原本的 ${cls}`)
  // 元件裡所有 class 屬性值的字都在原本的集合裡（加上原本電腦與手機空清單句用的 m-fine）
  const used = new Set([...list.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)))
  assert.deepEqual([...used].filter(c => !LIST_CLASSES.includes(c)).sort(), ['m-fine'], '元件沒有新增的 class')
})

test('#1763 C8a 接線：兩個殼各只剩一個 <asn-account-list>（含 card 插槽、裡面是帳號卡），元件有註冊', () => {
  assert.equal((panel.match(/<asn-account-list[\s>]/g) ?? []).length, 1)
  assert.equal((mhtml.match(/<asn-account-list[\s>]/g) ?? []).length, 1)
  // 電腦：版面照殼的 ATTRS（accountLayout＝split）；沒有帳號、也沒有額度讀取器時退回「讀不到」提示（v-if／v-else 接在元件標籤上）
  assert.match(panel, /<asn-account-list v-if="st\.myAccounts \|\| st\.quotaReaders" :layout="accountLayout"/)
  assert.match(panel, /<\/asn-account-list>\s*<small class="dv-none" v-else>\{\{ ROSTER_TEXT\.noList \}\}<\/small>/)
  assert.match(panel, /:vendors="vendorSections\(st\.myAccounts, st\.quotaReaders\)"/)
  assert.match(panel, /:guide-of="key => quotaGuideFor\(key, st\.quotaReaders\)"/)
  assert.match(panel, /:notices="loginNotices"/)
  assert.match(panel, /<asn-account-list[\s\S]*?<template #card="\{ vendor: v, acct: a \}">\s*<asn-account-card /)   // 標籤的屬性裡有箭頭函式（guide-of），不能用 [^>]* 掃
  // 手機：傳 stack；沒有額度指引
  assert.match(mhtml, /<asn-account-list v-if="acctSw\.tab === 'accounts' && acctMy" layout="stack" :title="acctMy\.title" :empty="acctMy\.empty" :notices="acctLoginNotices" :vendors="acctMy\.vendors">/)
  assert.ok(!/<asn-account-list[^>]*guide-of/.test(mhtml), '手機不傳額度指引')
  assert.match(mhtml, /<asn-account-list[^>]*>\s*<template #card="\{ vendor: v, acct: a \}">\s*<asn-account-card /)
  // 註冊
  assert.match(PANEL, /import \{ AsnAccountList \} from '\.\.\/\.\.\/parts\/account-list\.mjs'/)
  assert.match(PANEL, /components: \{[^}]*\bAsnAccountList\b/)
  assert.match(MJS, /import \{ AsnAccountList \} from '\.\.\/\.\.\/parts\/account-list\.mjs'/)
  assert.match(MJS, /app\.component\('AsnAccountList', AsnAccountList\)/)
})

test('#1763 C8a 沒搬的仍在殼裡：登入狀態與沒帳號提示在電腦殼；還沒登入 Codex 的那一列在手機殼、放在元件預設插槽裡；處理函式與資料一行沒動', () => {
  for (const cls of STAY_DESK) assert.ok(has(panel, cls), `settings-panel.mjs 還要有 ${cls}`)
  for (const cls of STAY_PHONE) assert.ok(has(mhtml, cls), `m.html 還要有 ${cls}`)
  const phoneList = /<asn-account-list[\s\S]*?<\/asn-account-list>/.exec(mhtml)[0]
  assert.ok(phoneList.includes('<ul class="m-dv-logins" v-if="acctLoginTargets.length">'), '還沒登入 Codex 的那一列在元件的預設插槽裡（所有廠牌區段之後、還在整塊裡面）')
  assert.ok(phoneList.indexOf('</template>') < phoneList.indexOf('m-dv-logins'), '預設插槽排在 card 插槽之後')
  const deskList = /<asn-account-list[\s\S]*?<\/asn-account-list>/.exec(panel)[0]
  assert.ok(!deskList.includes('dv-acctnotes'), '電腦上方的登入狀態在元件外面')
  // 處理函式與資料還在各殼（只是接進元件的 props／插槽）
  for (const fn of ['vendorSections', 'quotaGuideFor', 'loginNotices', 'devRows', 'pickMenu', 'pressDev', 'loginLostOf', 'rowResult', 'reloginHere', 'pressShareYes']) assert.ok(panel.includes(fn), `settings-panel.mjs 還在用 ${fn}`)
  for (const fn of ['acctMy', 'acctLoginNotices', 'acctDevRows', 'acctLoginLostOf', 'acctRowResult', 'acctDevPress', 'acctReloginPress', 'acctLoginTargets', 'acctLoginPress']) assert.ok(mhtml.includes(fn), `m.html 還在用 ${fn}`)
  // 廠牌圖示改由元件引入：殼裡沒有人再用的 vendorIcon／vendorIconSvg 一起拿掉（avatar 等別處的圖示不受影響）
  assert.ok(!/vendorIcon/.test(panel) && !/vendorIconSvg/.test(mhtml) && !/vendorIconSvg/.test(MJS), '殼裡沒有只為這一塊留下的廠牌圖示接線')
})

// ---- 電腦殼：真的掛載 SettingsPanel ----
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
    assert.deepEqual(m.findAll('.dv-my-v').map(s => s.getAttribute('data-vendor')), ['claude', 'codex'])
    assert.deepEqual(m.findAll('.dv-accts > .asn-acct').map(c => c.getAttribute('data-acct-card')), ['claude|one@x.test', 'claude|two@x.test', 'codex|c@x.test'], '三張帳號卡照廠牌與帳號順序放進各自的清單')
    assert.deepEqual(m.findAll('.dv-my-v').map(s => s.querySelectorAll('.dv-accts > .asn-acct').length), [2, 1])
    assert.equal(m.findAll('.dv-acctnotes').length, 1, '上方的登入狀態還在（在元件外面）')
    assert.ok(!sec.contains(m.find('.dv-acctnotes')))
    assert.equal(m.find('.dv-none'), null, '有帳號列表時不寫「讀不到」')
    // 卡片的「⋯」選單（menu 插槽）接上：電腦有額度讀取器時每張卡一個
    assert.equal(m.findAll('.dv-accts .asn-more-btn').length, 3, '三張卡各有一個「⋯」')
  } finally { m.unmount() }
})

test('電腦殼（真的掛載）：額度指引由殼傳 quotaGuideFor 進元件；沒開額度上報的 Grok 補一個空區段；沒帳號列表但有額度讀取器時整塊仍在，aria-label 用額度那邊的標題', async () => {
  const m = mountDesk({ myAccounts: null, quotaReaders: READERS() })
  try {
    await settle(m)
    const sec = m.find('section.dv-my')
    assert.ok(sec, '沒有帳號列表、有額度讀取器：整塊仍畫')
    assert.equal(sec.getAttribute('aria-label'), QUOTA_TEXT.accountsTitle)
    assert.deepEqual(m.findAll('.dv-my-v').map(s => s.getAttribute('data-vendor')), ['grok'])
    assert.equal(m.find('.dv-vq .dv-guide').textContent, quotaGuideFor('grok', READERS()))
    assert.equal(m.findAll('.dv-accts > *').length, 0)
    assert.equal(sec.firstElementChild.className, 'dv-my-v', '沒有 myAccounts 時沒有空清單句')
  } finally { m.unmount() }
})

test('電腦殼（真的掛載）：沒有帳號列表、也沒有額度讀取器：整塊不畫，寫「讀不到」提示；有列表但一個帳號都沒有：寫空清單句', async () => {
  const none = mountDesk({ myAccounts: null })
  try {
    await settle(none)
    assert.equal(none.find('.dv-my'), null)
    assert.equal(none.find('.dv-none').textContent, ROSTER_TEXT.noList)
  } finally { none.unmount() }
  const empty = mountDesk({ myAccounts: rosterView({ now: iso(NOW), accounts: [] }, { nodeLabel: label, now: NOW }) })
  try {
    await settle(empty)
    assert.equal(empty.find('.dv-my').firstElementChild.tagName, 'SMALL')
    assert.equal(empty.find('.dv-my').firstElementChild.textContent, ROSTER_TEXT.empty)
    assert.equal(empty.find('.dv-none'), null)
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

// ---- 手機殼：用 m.html 裡真的那一段 <asn-account-list …> 標籤，處理函式換成記錄呼叫的假函式 ----
const TAG = /<asn-account-list[\s\S]*?<\/asn-account-list>/.exec(HTML)?.[0] ?? ''
const phoneHost = ({ my = MY(), notices = [], targets = [], rows = () => [] } = {}) => {
  const calls = []
  const rec = name => (...a) => { calls.push([name, ...a.map(x => (x && x.account ? `帳號:${x.account}` : x))]) }
  return {
    calls,
    Host: {
      components: { AsnAccountList, AsnAccountCard },
      setup() {
        return {
          acctSw: { tab: 'accounts' }, acctMy: my, acctLoginNotices: notices, acctLoginTargets: targets, LOGIN_TEXT, LOGIN_VENDORS,
          acctDevRows: rows, acctLoginLostOf: () => false, acctRowResult: () => null, acctDevPress: rec('switch'), acctReloginPress: rec('relogin'), acctLoginPress: rec('login'),
        }
      },
      template: `<div>${TAG}</div>`,
    },
  }
}
const SWITCH_ROW = { node: NODE_H, label: '家用機', self: true, state: 'switch', look: 'switch', reason: '', current: false }
const rowsOf = (vendor, a) => accountDeviceRows([dev(NODE_H, true, [{ email: a.account, plan: 'pro', current: false }])], vendor, a.account, a.usedOn)

test('手機殼（真的掛載）：m.html 裡真的標籤畫出 section.m-dv-my（role=region），帳號卡走 stack 版面，沒有電腦版面的 class', async () => {
  assert.ok(TAG.includes('<asn-account-card'), '前提：取到手機殼那一段標籤')
  const { Host } = phoneHost()
  const m = mountComponent(Host)
  try {
    await settle(m)
    const sec = m.find('section.m-dv-my')
    assert.ok(sec && sec.getAttribute('role') === 'region' && sec.getAttribute('aria-label') === '我的帳號')
    assert.deepEqual(m.findAll('.m-dv-my-v').map(s => s.getAttribute('data-vendor')), ['claude', 'codex'])
    assert.equal(m.findAll('.m-dv-accts > li.asn-acct.is-stack').length, 3, '三張帳號卡都是手機版面')
    assert.ok(!/(^|[^\w-])dv-(my|vh|accts|lostnotes)/.test(m.container.innerHTML), '沒有電腦版面的 class')
    assert.equal(m.find('.m-dv-logins'), null, '沒有還沒登入的電腦就不畫那一列')
    assert.equal(m.find('.m-dv-lostnotes'), null)
  } finally { m.unmount() }
})

test('手機殼（真的掛載）：登入失效條、還沒登入 Codex 的電腦（預設插槽）都在整塊裡面、廠牌區段之後；按鈕行為照舊', async () => {
  const notices = [{ key: 'claude|one@x.test|N', text: '家用機的 Claude 登入已失效' }]
  const targets = [{ node: NODE_W, vendor: 'codex', label: '工作機' }]
  const { Host, calls } = phoneHost({ notices, targets, rows: () => [SWITCH_ROW] })
  const m = mountComponent(Host)
  try {
    await settle(m)
    const sec = m.find('section.m-dv-my')
    assert.deepEqual([...m.find('ul.m-dv-lostnotes').querySelectorAll('li')].map(li => li.textContent), notices.map(n => n.text))
    const kids = [...sec.children].map(c => c.className)
    assert.deepEqual(kids, ['m-dv-lostnotes', 'm-dv-my-v', 'm-dv-my-v', 'm-dv-logins'], '失效條 → 廠牌區段 → 還沒登入的電腦')
    const row = m.find('li.m-dv-loginrow')
    assert.equal(row.getAttribute('data-login'), `${NODE_W}|codex`)
    assert.equal(row.querySelector('small.m-fine').textContent, LOGIN_TEXT.pending(LOGIN_VENDORS.codex))
    await m.trigger(row.querySelector('button.m-btn'), 'click')
    assert.deepEqual(calls.at(-1), ['login', { node: NODE_W, vendor: 'codex', label: '工作機' }])
    // 帳號卡的「切換」走 acctDevPress（帶那一列與那個帳號）
    const first = m.find('.m-dv-accts .asn-acct')
    await m.trigger([...first.querySelectorAll('button.dv-devbtn')].find(b => b.textContent.trim() === '切換'), 'click')
    assert.deepEqual(calls.at(-1), ['switch', SWITCH_ROW, '帳號:one@x.test'])
  } finally { m.unmount() }
  const ghost = phoneHost({ rows: rowsOf })
  const g = mountComponent(ghost.Host)
  try { await settle(g); assert.equal(g.findAll('.m-dv-accts .asn-acct').length, 3, '真的設備列函式算出來的資料也畫得出來') } finally { g.unmount() }
})

test('手機殼（真的掛載）：帳號一個都沒有時寫空清單句（p.m-fine，整塊第一個），不畫廠牌區段', async () => {
  const { Host } = phoneHost({ my: rosterView({ now: iso(NOW), accounts: [] }, { nodeLabel: label, now: NOW }) })
  const m = mountComponent(Host)
  try {
    await settle(m)
    const first = m.find('section.m-dv-my').firstElementChild
    assert.equal(first.tagName, 'P')
    assert.equal(first.className, 'm-fine')
    assert.equal(first.textContent, ROSTER_TEXT.empty)
    assert.equal(m.findAll('.m-dv-my-v').length, 0)
  } finally { m.unmount() }
})
