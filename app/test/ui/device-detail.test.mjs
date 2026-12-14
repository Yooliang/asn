// 「設備詳情」與「換新電腦」共用元件 AsnDeviceDetail／AsnDeviceReplace（#1763 C7b-1，U9 後半的非資安部分）：
// 電腦（split，SettingsPanel 的 devices 頁）與手機（stack，m.html 的設備與帳號頁）用同一組元件，畫面與行為只搬不改。
// 兩個殼都真的掛載：電腦掛 SettingsPanel，手機用 m.html 裡真的那個 <asn-device-detail …> 開頭標籤配上記錄呼叫的假處理函式。
// 不動的（C7b-2）：被擋下的提示與重新接受、指紋列、確認這支手機、新電腦引導卡與安裝／登入進度、工作管理員分頁——仍在殼裡，用插槽放回原位；這裡守插槽位置沒跑掉。
// 版面是否溢出、計算樣式是否一致，要用真瀏覽器量（happy-dom 不排版），在 PR 的計算樣式比對裡做。
// 「只改一邊」：沒有動 CSS；兩邊的 class（dv-*、m-dv-*）都沿用原本的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnDeviceDetail, AsnDeviceReplace, DEVICE_DETAIL_LAYOUTS, DEVICE_REPLACE_LAYOUTS } from '../../ui/parts/device-detail.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { QUOTA_TEXT } from '../../ui/lib/account/quota-readers.mjs'
import { IDENTITY_TEXT } from '../../ui/lib/device/device-identity.mjs'
import { ACTION_TEXT, DEVICE_DETAIL_TEXT } from '../../ui/lib/device/device-order.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP } from '../../ui/shells/platform-attrs.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const vend = (key, label, accounts) => ({ key, label, account: '', reported: accounts.length > 0, extra: '', accounts, switchable: false, switchHint: '' })
const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [vend('claude', 'Claude', [{ email: `${key}@b.c`, plan: 'pro', current: true }])], ...o })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const peer = (node, o = {}) => ({ node, label: node, name: node, fingerprint: '0123456789abcdef', firstSeen: '', firstSeenMs: 0, loginOk: false, ...o })
const KNOWN = (peers = [], o = {}) => ({ ownFp: 'AABBCCDDEEFF00112233', qr: null, busy: false, peers, error: '', renameError: '', ...o })
const READERS = (o = {}) => ({ grok: false, grokInstalled: true, agy: false, busy: false, msg: '', confirm: '', code: null, extra: false, extraRefresh: false, extraDirs: [], minimax: [], minimaxSupported: true, status: { grok: '', agy: '' }, copied: false, ...o })
const DEVICES = () => [
  dev('H', '家用機', { self: true }), dev('W', '工作機'),
  dev('G', '舊電腦', { online: false, onlineText: '離線', hidden: true }),
  dev('P', '小明的手機', { kind: '手機', kindLabel: '手機', phone: true }),
]
const mountDesk = (st = {}, props = {}) => mountComponent(SettingsPanel, { st: { devices: DEVICES(), accounts: ACCT, known: KNOWN(), ...st }, meAv: '', catKey: 'devices', ...props })

// ---- 手機殼：用 m.html 裡真的那個開頭標籤；處理函式換成記錄呼叫的假函式（真的處理函式在 m.js，由 mobile-known-peers／device-list-page 等測試掃原始碼守） ----
const HTML = read('../../ui/pages/m/m.html')
const OPEN = /<asn-device-detail[^>]*>/.exec(HTML)?.[0]
const phoneHost = ({ cur = dev('W', '工作機'), curKnown = peer('W'), renamingNode = '', kpError = '', vpNote = '', noteOwn = false, text = '', err = '', busy = false } = {}) => {
  const calls = []
  const rec = name => (...a) => { calls.push([name, ...a.map(x => (x && x.type ? `事件:${x.type}` : x && x.key ? `設備:${x.key}` : x))]) }
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      const { reactive, computed } = globalThis.Vue
      const dn = reactive({ node: renamingNode, text, busy, err })
      return {
        deviceDetailLayout: ATTRS_ANDROID.layout, acctCur: cur, curKnown, dn, dnHint: computed(() => (dn.text.trim() === '' ? '' : dn.text.length > 40 ? '名字太長' : '')),
        KNOWN_TEXT: { renameLabel: '這台設備的名字', renameHint: '所有設備都會顯示這個名字', renameSave: '儲存', renameCancel: '取消' },
        kp: reactive({ error: kpError }), vp: reactive({ note: vpNote, noteOwn }),
        devRenameStart: rec('start'), devRenameSave: rec('save'), devRenameCancel: rec('cancel'), acctShowBack: rec('showBack'), acctAskRemove: rec('askRemove'),
      }
    },
    template: `<div>${OPEN}<template #block><i class="slot-block"></i></template><template #fp><b class="slot-fp"></b></template><template #after><u class="slot-after"></u></template></asn-device-detail></div>`,
  }
  return { Host, calls }
}

// ---- 版面接線：兩個殼真的掛載 ----
test('版面接線（電腦）：真的掛載 SettingsPanel，進到某台的詳情畫出 split 版面（dv-dev／dv-dev-h／dv-cards／set-card），沒有手機版面的 class', async () => {
  const m = mountDesk({}, { dev: 'W' })
  try {
    await settle(m)
    const sec = m.find('section.dv-dev')
    assert.ok(sec, '有詳情區')
    assert.equal(sec.getAttribute('aria-label'), '工作機')
    assertNoEl(m, '.m-dv-node')
    assert.equal(sec.querySelector('.dv-dev-h h3.dv-name').textContent, '工作機')
    assert.equal(sec.querySelector('.dv-dev-h .dv-back').textContent.trim(), '‹')
    assert.ok(sec.querySelector('.dv-dev-h .dv-tag.on'), '在線標籤')
    assert.ok(!sec.querySelector('.dv-dev-h .dv-tag.kind'), '電腦類型標籤多餘，不顯示')
    assert.ok(sec.querySelector('.dv-cards'))
    const titles = m.findAll('.dv-cards h3.set-h').map(h => h.textContent.trim())
    assert.equal(titles[0], IDENTITY_TEXT.title, '第一張是身份卡，標題用「這台是哪一台」')
    assert.equal(titles.at(-1), ACTION_TEXT.title, '最後一張是動作卡')
    assert.ok(sec.querySelector('.set-card.dvid-actions'))
    assert.ok(!sec.querySelector('.dv-qread'), '別台沒有「這台讀額度」')
  } finally { m.unmount() }
})
test('版面接線（手機）：真的掛載 m.html 的標籤，畫出 stack 版面（m-dv-node／m-dv-info／m-dv-sech），沒有電腦版面的 class', async () => {
  const { Host } = phoneHost()
  const m = mountComponent(Host)
  try {
    await settle(m)
    const sec = m.find('section.m-dv-node')
    assert.ok(sec && sec.getAttribute('role') === 'region')
    assert.equal(sec.getAttribute('aria-label'), '工作機')
    assertNoEl(m, '.dv-dev'); assertNoEl(m, '.dv-cards'); assertNoEl(m, '.set-card')
    assert.deepEqual(m.findAll('.m-dv-info h4.m-dv-sech').map(h => h.textContent), [DEVICE_DETAIL_TEXT.asn, DEVICE_DETAIL_TEXT.fingerprint], '#2983 沒有「這台是哪一台」「要處理這台設備」兩個標題；這台有 ASN 與指紋兩區')
    assert.ok(m.find('.m-dv-info .dvid .m-dv-logo svg path'), '最上面是平台標誌')
    assert.ok(m.find('.m-dv-info .m-dv-btns.m-dv-actions button.m-dv-refresh'), '改名鈕（#2105 還沒換的裸按鈕，40 高）')
    assert.equal(m.find('.m-dv-actions').closest('[data-toast-anchor="foot"]') !== null, true, '底部控制項是結果提示要避開的那一塊（詳情沒有「關閉」鈕了）')
  } finally { m.unmount() }
})
test('插槽位置（手機）：block 在最前面；fp 在身份之後、after 在 fp 之後、兩個都在動作之前；每個插槽都不多包一層', async () => {
  const { Host } = phoneHost()
  const m = mountComponent(Host)
  try {
    await settle(m)
    const kids = [...m.find('section.m-dv-node').children].map(e => e.className.split(' ')[0] || e.tagName.toLowerCase())
    assert.deepEqual(kids.filter(Boolean), ['slot-block', 'dv-tabs', 'm-dv-info'])
    const before = (a, b) => Boolean(m.find(a).compareDocumentPosition(m.find(b)) & 4)
    assert.ok(before('.m-dv-info .dvid', '.slot-fp') && before('.slot-fp', '.slot-after') && before('.slot-after', '.m-dv-actions'), '身份 → 指紋 → 插槽區塊 → 動作')
    assert.ok(m.find('.slot-after').parentElement === m.find('.m-dv-info'), 'after 插槽原位展開')
    assert.equal(m.find('.slot-fp').parentElement.querySelector('h4.m-dv-sech').textContent, DEVICE_DETAIL_TEXT.fingerprint, 'fp 接在「指紋」標題下面')
  } finally { m.unmount() }
})
test('插槽位置（電腦）：被擋下的提示、分頁鈕留在殼裡，在詳情的標頭之後、卡片之前（真的掛載 SettingsPanel）', async () => {
  const m = mountDesk({ known: KNOWN([peer('W', { blocked: true })]) }, { dev: 'W' })
  try {
    await settle(m)
    const kids = [...m.find('section.dv-dev').children].map(e => e.className.split(' ')[0])
    assert.deepEqual(kids.slice(0, 4), ['dv-dev-h', 'dv-block', 'dv-tabs', 'dv-cards'])
    assert.equal(m.find('.dv-block button').className.includes('st-danger'), true, '「重新認這台」仍是危險鈕（仍在殼裡）')
  } finally { m.unmount() }
})
test('殼的接線字面：電腦取 ATTRS_DESKTOP.layout（split）、手機取 ATTRS_ANDROID.layout（stack）；兩個殼都傳 :layout，不再自己刻詳情與換新電腦樣板', () => {
  assert.equal(ATTRS_DESKTOP.layout, 'split'); assert.equal(ATTRS_ANDROID.layout, 'stack')
  assert.deepEqual([...DEVICE_DETAIL_LAYOUTS], ['split', 'stack']); assert.deepEqual([...DEVICE_REPLACE_LAYOUTS], ['split', 'stack'])
  const desk = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(jsSource('ui/pages/m/m.js'), /const deviceDetailLayout = ATTRS_ANDROID\.layout/)
  assert.match(OPEN, /\s:layout="deviceDetailLayout"/, '元件預設是 split，手機沒傳 :layout 會靜默畫成電腦版面')
  assert.equal((HTML.match(/<asn-device-detail[\s>]/g) || []).length, 1); assert.equal((HTML.match(/<asn-device-replace[\s>]/g) || []).length, 1)
  assert.equal((HTML.match(/m-dv-node|m-dv-info|m-known-edit|m-dv-sech|m-dv-replace/g) || []).length, 0, 'm.html 不再有自己刻的詳情與換新電腦樣板')
  assert.equal((desk.match(/class="dv-dev"|class="dv-dev-h"|dv-cards|class="set-card dv-qread|class="dv-replace|dv-rename"/g) || []).length, 0, 'settings-panel 不再有自己刻的詳情與換新電腦樣板')
})

// ---- 改名（電腦、手機）：輸入只在元件裡，按鈕只送事件，殼接到原本的處理函式 ----
test('改名（電腦）：改名 → 輸入框（v-model）→ 不合規則的提示 → 儲存送 device-rename（名字去頭尾空白）→ 收起；取消送 device-rename-clear', async () => {
  const m = mountDesk({}, { dev: 'W' })
  try {
    await settle(m)
    assertNoEl(m, 'form.dv-rename')
    await m.trigger(m.findByText('改名'), 'click'); await settle(m)
    assert.deepEqual(m.emitted('act'), [['device-rename-clear', undefined]], '開始改名先清舊錯誤')
    const input = m.find('form.dv-rename input[type="text"]')
    assert.ok(input && input.getAttribute('maxlength') === '40' && input.getAttribute('aria-label') === '這台設備的名字')
    const save = () => m.findByText('儲存')
    assert.equal(input.value, '工作機', '有名字的設備，輸入框帶出目前的名字')
    await m.trigger(input, 'input', { value: '' }); await settle(m)
    assert.equal(save().disabled, true, '空白不能儲存')
    await m.trigger(input, 'input', { value: '  新名字  ' }); await settle(m)
    assert.equal(save().disabled, false)
    await m.trigger(m.find('form.dv-rename'), 'submit'); await settle(m)
    assert.deepEqual(m.emitted('act').at(-1), ['device-rename', { node: 'W', name: '新名字' }])
    assertNoEl(m, 'form.dv-rename', '儲存後收起輸入框')
    await m.trigger(m.findByText('改名'), 'click'); await settle(m)
    await m.trigger(m.findByText('取消'), 'click'); await settle(m)
    assert.equal(m.emitted('act').at(-1)[0], 'device-rename-clear')
    assertNoEl(m, 'form.dv-rename')
  } finally { m.unmount() }
})
test('改名（電腦）：名字太長要顯示提示並不能儲存；後台回的改名錯誤顯示在身份卡', async () => {
  const m = mountDesk({ known: KNOWN([], { renameError: '改名沒成功' }) }, { dev: 'W' })
  try {
    await settle(m)
    assert.equal(m.find('.set-card small.pair-warn[role="alert"]').textContent.trim(), '改名沒成功')
    await m.trigger(m.findByText('改名'), 'click'); await settle(m)
    await m.trigger(m.find('form.dv-rename input'), 'input', { value: '長'.repeat(41) }); await settle(m)
    assert.ok(m.find('form.dv-rename small.pair-warn[role="alert"]'), '有規則提示')
    assert.equal(m.findByText('儲存').disabled, true)
  } finally { m.unmount() }
})
test('改名（手機）：m.html 的標籤把開始、儲存、取消接到 devRenameStart／devRenameSave／devRenameCancel；輸入框綁 dn.text；提示與失敗各顯示', async () => {
  const cur = dev('W', '工作機')
  const a = phoneHost({ cur })
  const m = mountComponent(a.Host)
  try {
    await settle(m)
    await m.trigger(m.findByText('改名'), 'click')
    assert.deepEqual(a.calls, [['start', '設備:W']], '開始改名帶這台設備')
  } finally { m.unmount() }
  const b = phoneHost({ cur, renamingNode: 'W', text: '工作機二號', err: '沒成功' })
  const n = mountComponent(b.Host)
  try {
    await settle(n)
    const form = n.find('form.m-known-edit')
    assert.ok(form && !n.find('.m-dv-actions'), '改名中：換成輸入表單、動作列收起')
    const input = form.querySelector('input.m-input')
    assert.equal(input.value, '工作機二號', '輸入框綁 dn.text')
    assert.equal(input.getAttribute('aria-label'), '這台設備的名字'); assert.equal(input.getAttribute('maxlength'), '40')
    assert.equal(form.querySelector('small.m-fine').textContent, '所有設備都會顯示這個名字')
    assert.equal(form.querySelector('small.m-err[role="alert"]').textContent, '沒成功', '後台的失敗顯示出來')
    await n.trigger(input, 'input', { value: '長'.repeat(41) }); await settle(n)
    assert.equal(form.querySelectorAll('small.m-err').length, 2, '輸入時即時提示＋後台失敗兩行')
    assert.equal(n.findByText('儲存').disabled, true, '名字不合規則不能儲存')
    await n.trigger(input, 'input', { value: '好名字' }); await settle(n)
    assert.equal(n.findByText('儲存').disabled, false)
    await n.trigger(form, 'submit'); await n.trigger(n.findByText('取消'), 'click')
    assert.deepEqual(b.calls.map(c => c[0]), ['save', 'cancel'], '儲存、取消各接到 devRenameSave／devRenameCancel')
  } finally { n.unmount() }
  const c = phoneHost({ cur, renamingNode: 'W', text: 'x', busy: true })
  const q = mountComponent(c.Host)
  try { await settle(q); assert.equal(q.findByText('儲存').disabled, true); assert.equal(q.findByText('取消').disabled, true, '處理中兩顆都不能按') } finally { q.unmount() }
})

// ---- 顯示回來、永久移除（電腦、手機）：條件照舊，確認在原位 ----
test('顯示回來與永久移除（電腦）：已隱藏才有「顯示回名單」送 device-show；在線的不能移除（變灰＋說明）；離線的按下才出確認，確定才送 device-remove', async () => {
  const on = mountDesk({}, { dev: 'W' })
  try {
    await settle(on)
    assert.ok(!on.findByText('顯示回名單'), '沒隱藏的沒有「顯示回名單」')
    assert.equal(on.findByText('永久移除').disabled, true, '在線不能移除')
    assert.ok(on.find('small.dvid-why'), '變灰有說明')
  } finally { on.unmount() }
  const m = mountDesk({}, { dev: 'G' })
  try {
    await settle(m)
    await m.trigger(m.findByText('顯示回名單'), 'click')
    assert.deepEqual(m.emitted('act'), [['device-show', 'G']])
    assert.ok(!m.find('small.dvid-why'), '離線的可以移除，沒有說明')
    await m.trigger(m.findByText('永久移除'), 'click'); await settle(m)
    assert.ok(m.find('.asn-confirm'), '按了出現確認')
    assert.ok(!m.findByText('顯示回名單') && !m.find('.dv-card-act button.st-danger'), '確認時收起其他動作')
    await m.trigger(m.findByText('取消', '.asn-confirm button'), 'click'); await settle(m)
    assertNoEl(m, '.asn-confirm')
    await m.trigger(m.findByText('永久移除'), 'click'); await settle(m)
    await m.trigger(m.findByText('確定移除'), 'click'); await settle(m)
    assert.deepEqual(m.emitted('act').filter(e => e[0] === 'device-remove'), [['device-remove', 'G']])
    assert.ok(m.find('ul.dv-list') && !m.find('section.dv-dev'), '送出後回到列表')
  } finally { m.unmount() }
})
test('顯示回來與永久移除（手機）：條件與順序照舊；本機沒有移除；在線的移除變灰；按鈕只送事件', async () => {
  const hid = dev('G', '舊電腦', { online: false, onlineText: '離線', hidden: true })
  const a = phoneHost({ cur: hid })
  const m = mountComponent(a.Host)
  try {
    await settle(m)
    const btns = m.findAll('.m-dv-actions button').map(b => b.textContent.trim())
    assert.deepEqual(btns, ['改名', '顯示回名單', '永久移除'], '順序：改名、顯示回名單、永久移除')
    assert.ok(m.find('.m-dv-actions .m-dv-danger') && !m.find('.asn-help'), '能移除就沒有「？」')
    await m.trigger(m.findByText('顯示回名單'), 'click'); await m.trigger(m.findByText('永久移除'), 'click')
    assert.deepEqual(a.calls.map(c => c[0]), ['showBack', 'askRemove'])
  } finally { m.unmount() }
  const online = phoneHost({ cur: dev('W', '工作機') })
  const o = mountComponent(online.Host)
  try {
    await settle(o)
    assert.equal(o.findByText('永久移除').disabled, true); assert.ok(o.find('.m-dv-actions .asn-help'), '在線不能移除，旁邊有「？」')
    assert.ok(!o.find('.asn-note') && !o.container.textContent.includes(ACTION_TEXT.removeAfterOffline), '原因平常收著')
    await o.trigger(o.find('.asn-help'), 'click'); await settle(o)
    assert.equal(o.find('.asn-note').textContent, ACTION_TEXT.removeAfterOffline, '點「？」才出原因')
    assert.equal(o.find('.asn-help').getAttribute('aria-expanded'), 'true')
    await o.trigger(o.find('.asn-help'), 'click'); await settle(o)
    assert.ok(!o.find('.asn-note'), '再點收起')
    assert.deepEqual(online.calls, [], '「？」不是動作鈕')
    assert.ok(!o.findByText('顯示回名單'))
  } finally { o.unmount() }
  const self = phoneHost({ cur: dev('H', '這支手機', { self: true }) })
  const s = mountComponent(self.Host)
  try { await settle(s); assert.ok(!s.findByText('永久移除') && !s.find('.asn-help'), '本機沒有移除與說明') } finally { s.unmount() }
})
test('錯誤與提示（手機）：殼的錯誤與只屬於這台的提示各自顯示成 m-err；沒有就不畫', async () => {
  const a = mountComponent(phoneHost({ kpError: '沒成功', vpNote: '要先確認', noteOwn: true }).Host)
  // #3009：確認指紋的提示緊接在指紋區下面，殼的錯誤仍在頁尾，所以提示排前面
  try { await settle(a); assert.deepEqual(a.findAll('.m-dv-info p.m-err[role="alert"]').map(p => p.textContent), ['要先確認', '沒成功']) } finally { a.unmount() }
  const b = mountComponent(phoneHost({ vpNote: '別處的提示', noteOwn: false }).Host)
  try { await settle(b); assert.equal(b.findAll('.m-dv-info p.m-err').length, 0, '不是設定頁自己的提示不顯示') } finally { b.unmount() }
})

// ---- 額度讀取器（電腦）：開關、風險、MiniMax 表單 ----
test('額度讀取器（電腦）：只有這台自己有；各廠牌都沒有開關；沒有額外帳號就沒有那一列', async () => {
  const m = mountDesk({ quotaReaders: READERS({ grok: true }) }, { dev: 'H' })
  try {
    await settle(m)
    assert.ok(m.find('.set-card.dv-qread'))
    assert.deepEqual(m.findAll('li.dv-qrow').map(r => r.getAttribute('data-reader')), ['grok', 'gemini', 'minimax'], '沒有額外帳號：沒有 claude 那一列')
    assert.equal(m.findAll('.dv-qrows input[type=checkbox]').length, 0)
  } finally { m.unmount() }
  const other = mountDesk({ quotaReaders: READERS() }, { dev: 'W' })
  try { await settle(other); assertNoEl(other, '.dv-qread', '別台設備不放這一區') } finally { other.unmount() }
})
test('額度讀取器（電腦）：Claude 額外帳號——自動換新的風險在按鈕之前；確認當下兩條風險都看得到；按鈕送 quota-refresh', async () => {
  const dirs = [{ name: 'a', status: '登入失效，要重新登入' }]
  const m = mountDesk({ quotaReaders: READERS({ extra: true, extraDirs: dirs, confirm: 'refresh' }) }, { dev: 'H' })
  try {
    await settle(m)
    const row = m.find('li[data-reader="claude"]')
    assert.ok(row.textContent.includes('登入失效，要重新登入'))
    assert.equal(row.querySelectorAll('.asn-status.k-fail').length, 1, '額外帳號的狀態')
    assert.equal(row.querySelectorAll('.asn-note.asn-note-warn').length, 1, '確認當下的風險是警示')
    assert.ok(row.querySelector('.asn-note-warn').textContent.includes(QUOTA_TEXT.refreshRisk) && row.querySelector('.asn-note-warn').textContent.includes(QUOTA_TEXT.refreshWarn), '兩條風險都在')
    assert.equal(row.querySelectorAll('small.acct-warn').length, 0)
    assert.ok(!row.querySelector('.dv-ibtns'), '確認當下按鈕在警示裡，不重複')
    const btn = row.querySelector('.asn-note-warn .asn-note-action button')
    assert.equal(btn.textContent.trim(), QUOTA_TEXT.refreshConfirm)
    await m.trigger(btn, 'click')
    assert.deepEqual(m.emitted('act').at(-1), ['quota-refresh', true])
    assert.ok(row.querySelector('details summary'), '平常的說明收在可展開處')
  } finally { m.unmount() }
})
test('額度讀取器（電腦）：MiniMax——加入帳號才展開輸入欄；送出送 quota-mm-add、清空並收起；移除要確認字；沒有金鑰的帳號有提示', async () => {
  const m = mountDesk({ quotaReaders: READERS({ minimax: [{ email: 'a@x.test', hasKey: false, status: '' }], confirm: 'minimax\na@x.test' }) }, { dev: 'H' })
  try {
    await settle(m)
    assertNoEl(m, 'form.dv-mm', '沒按「加入帳號」不展開')
    assert.ok(m.findByText(QUOTA_TEXT.minimaxNoKey, '.asn-status.k-fail'), '沒金鑰的提示')
    assert.equal(m.find('.dv-acct .dv-side button').textContent.trim(), QUOTA_TEXT.minimaxConfirmRemove, '二次確認的字')
    assert.ok(m.find('.dv-acct .dv-side button').className.includes('st-danger'), '移除是危險鈕')
    await m.trigger(m.find('.dv-acct .dv-side button'), 'click')
    assert.deepEqual(m.emitted('act').at(-1), ['quota-mm-remove', 'a@x.test'])
    await m.trigger(m.findByText(QUOTA_TEXT.minimaxOpen), 'click'); await settle(m)
    const form = m.find('form.dv-mm')
    assert.ok(form, '按了才展開')
    const [mail, key] = [...form.querySelectorAll('input')]
    assert.equal(mail.type, 'email'); assert.equal(key.type, 'password'); assert.equal(key.getAttribute('autocomplete'), 'off')
    await m.trigger(mail, 'input', { value: 'b@x.test' }); await m.trigger(key, 'input', { value: 'SECRET-TEST' })
    await m.trigger(form, 'submit'); await settle(m)
    assert.deepEqual(m.emitted('act').at(-1), ['quota-mm-add', { email: 'b@x.test', key: 'SECRET-TEST' }])
    assertNoEl(m, 'form.dv-mm', '送出後收起並清空')
  } finally { m.unmount() }
})
test('額度讀取器（電腦）：這台不支援 MiniMax 寫原因；滿 2 個帳號就沒有「加入帳號」', async () => {
  const no = mountDesk({ quotaReaders: READERS({ minimaxSupported: false }) }, { dev: 'H' })
  try { await settle(no); assert.ok(no.find('li[data-reader="minimax"]').textContent.includes(QUOTA_TEXT.minimaxUnsupported)); assertNoEl(no, 'form.dv-mm') } finally { no.unmount() }
  const full = mountDesk({ quotaReaders: READERS({ minimax: [{ email: 'a@x.test', hasKey: true, status: '' }, { email: 'b@x.test', hasKey: true, status: '' }] }) }, { dev: 'H' })
  try { await settle(full); assert.ok(full.findByText(QUOTA_TEXT.minimaxOpen) === null, '滿 2 個帳號就沒有「加入帳號」') } finally { full.unmount() }
})

// ---- 連線安全、信任（電腦） ----
test('連線安全（電腦）：本機看自己的指紋，別台看認得的；沒有就不畫；「允許別台設備替這台切換帳號」只有本機、送 acct-allow-switch', async () => {
  const me = mountDesk({}, { dev: 'H' })
  try {
    await settle(me)
    assert.equal(me.find('.dv-safety code.pair-fp').textContent, 'AABB CCDD EEFF 0011 2233')
    const box = me.find('.dv-safety button[role="switch"]')
    assert.equal(box.getAttribute('aria-checked'), 'true')
    assert.equal(me.findAll('input[type="checkbox"]').length, 0)
    await me.trigger(box, 'click')
    assert.deepEqual(me.emitted('act').at(-1), ['acct-allow-switch', false])
  } finally { me.unmount() }
  const other = mountDesk({ known: KNOWN([peer('W', { firstSeen: '11-01 10:00', fingerprint: 'ffeeddccbbaa9988' })]) }, { dev: 'W' })
  try {
    await settle(other)
    assert.match(other.find('.dv-safety code.pair-fp').textContent, /ffee/i, '別台看認得的紀錄裡的指紋')
    assert.ok(other.find('.dv-safety dl.dv-kv').textContent.includes('11-01 10:00'), '第一次連線')
    assert.ok(!other.find('.dv-safety button[role="switch"]'), '別台沒有切換帳號的開關')
  } finally { other.unmount() }
  const none = mountDesk({ known: KNOWN([]) }, { dev: 'W' })
  try { await settle(none); assertNoEl(none, '.dv-safety', '沒有指紋、又不是本機：整張卡不畫') } finally { none.unmount() }
})
test('信任（電腦）：是手機、或已經勾過才顯示；開關送 known-login-ok，送出後停在目前的值（按「先不要」不殘留開啟）', async () => {
  const m = mountDesk({ known: KNOWN([peer('P'), peer('W')]) }, { dev: 'P' })
  try {
    await settle(m)
    const trust = m.findAll('.set-card').find(c => c.querySelector('h3.set-h')?.textContent === '信任')
    assert.ok(trust, '手機有「信任」卡')
    const cb = trust.querySelector('button[role="switch"]')
    assert.equal(cb.getAttribute('aria-checked'), 'false')
    assert.equal(trust.querySelectorAll('input[type="checkbox"]').length, 0)
    await m.trigger(cb, 'click'); await settle(m)
    assert.deepEqual(m.emitted('act').at(-1), ['known-login-ok', { node: 'P', on: true }])
    assert.equal(cb.getAttribute('aria-checked'), 'false', '還沒真的存下去，開關停在目前的值')
  } finally { m.unmount() }
  const pc = mountDesk({ known: KNOWN([peer('W')]) }, { dev: 'W' })
  try { await settle(pc); assert.ok(!pc.findAll('.set-card').some(c => c.querySelector('h3.set-h')?.textContent === '信任'), '電腦沒勾過：不畫') } finally { pc.unmount() }
  const was = mountDesk({ known: KNOWN([peer('W', { loginOk: true })]) }, { dev: 'W' })
  try {
    await settle(was)
    const t = was.findAll('.set-card').find(c => c.querySelector('h3.set-h')?.textContent === '信任')
    assert.ok(t && t.querySelector('button[role="switch"]').getAttribute('aria-checked') === 'true' && t.querySelector('small.pair-warn'), '開過的不論哪一台都看得到、取消得掉，並附警語')
  } finally { was.unmount() }
})

// ---- 換新電腦卡片（電腦、手機） ----
const CARDS = () => [{ id: 'N1', title: '有一台新的電腦連上了', intro: '「新機」是第一次連上。它是用來取代哪一台嗎？', candidates: [{ id: 'O1', label: '舊機一', line: '離線中' }, { id: 'O2', label: '舊機二', line: '離線中' }], sel: 'O1', explain: '取代後，舊機一 會移到「已移除的設備」。', keepLabel: '不是，兩台都留', replaceLabel: '取代 舊機一' }]
test('換新電腦（電腦）：真的掛載 SettingsPanel，畫出 dv-replace 卡；選誰送 replace-pick、保留送 replace-keep、取代送 replace-do；處理中全灰', async () => {
  const m = mountDesk({ replace: { cards: CARDS(), busy: '', error: '', note: '' } })
  try {
    await settle(m)
    const sec = m.find('section.dv-replace')
    assert.ok(sec && sec.getAttribute('data-replace') === 'N1' && sec.getAttribute('role') === 'region')
    assert.equal(sec.querySelector('h3.dv-replace-h').textContent, '有一台新的電腦連上了')
    const radios = [...sec.querySelectorAll('input[type="radio"]')]
    assert.deepEqual(radios.map(r => [r.value, r.checked]), [['O1', true], ['O2', false]])
    assert.ok(radios.every(r => r.getAttribute('name') === 'rp-N1' && r.getAttribute('aria-label').startsWith('選擇要取代')))
    await m.trigger(radios[1], 'change')
    await m.trigger(m.findByText('不是，兩台都留'), 'click'); await m.trigger(m.findByText('取代 舊機一'), 'click')
    assert.deepEqual(m.emitted('act'), [['replace-pick', { node: 'N1', old: 'O2' }], ['replace-keep', 'N1'], ['replace-do', { node: 'N1', old: 'O1' }]])
    assert.ok(m.findByText('不是，兩台都留').className.includes('asn-btn') && m.findByText('取代 舊機一').className.includes('lv-primary'), '共用按鈕：取代是主要鈕')
    assert.ok(m.find('section.dv-replace') && m.find('ul.dv-list'), '卡片在設備列表上面')
    assert.ok(m.find('section.dv-replace').compareDocumentPosition(m.find('ul.dv-list')) & 4, '卡片在清單之前')
  } finally { m.unmount() }
  const busy = mountDesk({ replace: { cards: CARDS(), busy: 'N1', error: '沒成功', note: '好了' } })
  try {
    await settle(busy)
    assert.ok(busy.findAll('section.dv-replace input, section.dv-replace button').every(e => e.disabled), '處理中全部不能按')
    assert.ok(busy.findByText('處理中…'))
    assert.equal(busy.find('p.dv-replace-note[role="status"]').textContent, '好了'); assert.equal(busy.find('p.dv-replace-err[role="alert"]').textContent, '沒成功')
  } finally { busy.unmount() }
})
test('換新電腦（手機）：m.html 的標籤把選誰、保留、取代接到 replacePick／replaceKeep／replaceDo；沒有卡片就什麼都不畫', async () => {
  const tag = /<asn-device-replace[^>]*>/.exec(HTML)[0]
  const calls = []
  const Host = {
    components: { AsnDeviceReplace },
    setup() {
      const { reactive } = globalThis.Vue
      return { deviceDetailLayout: ATTRS_ANDROID.layout, replaceCards: CARDS(), replaceSt: reactive({ busy: '', note: '提示', error: '失敗' }), replacePick: (...a) => calls.push(['pick', ...a]), replaceKeep: (...a) => calls.push(['keep', ...a]), replaceDo: (...a) => calls.push(['do', ...a]) }
    },
    template: `<div>${tag}</div>`,
  }
  const m = mountComponent(Host)
  try {
    await settle(m)
    const sec = m.find('section.m-dv-replace')
    assert.ok(sec && !m.find('.dv-replace'))
    await m.trigger([...sec.querySelectorAll('input[type="radio"]')][1], 'change')
    await m.trigger(m.findByText('不是，兩台都留'), 'click'); await m.trigger(m.findByText('取代 舊機一'), 'click')
    assert.deepEqual(calls, [['pick', 'N1', 'O2'], ['keep', 'N1'], ['do', 'N1', 'O1']])
    assert.ok(m.find('p.m-note.m-dv-replace-note[role="status"]') && m.find('p.m-err.m-dv-replace-err[role="alert"]'))
    assert.ok(m.findByText('取代 舊機一').classList.contains('lv-primary'), '#2105 手機取代鈕走共用主要按鈕')
  } finally { m.unmount() }
  for (const layout of ['split', 'stack']) {
    const none = mountComponent(AsnDeviceReplace, { layout, cards: [] })
    try { assert.equal(none.container.textContent.trim(), '', `${layout}：沒有卡片不畫`) } finally { none.unmount() }
  }
})

// ---- 元件本身的守門 ----
test('元件只畫與發事件：沒有 invoke、儲存、剪貼簿、v-html、行內樣式；不新增 class；不 import caps、生物辨識、QR', () => {
  const src = read('../../ui/parts/device-detail.mjs')
  const code = src.replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /invoke\(|localStorage|sessionStorage|clipboard|fetch\(|v-html|\bstyle="/)
  assert.doesNotMatch(code, /caps|biometric|qrScan|qrShow|AsnAndroid|__TAURI__|userAgent/, '電腦與手機的差異只由 layout 決定，不加能力名稱')
  assert.doesNotMatch(code, /from '\.\.\/lib\/(tauri|mobile-confirm|hold-press|mobile-known-peers)\.mjs'/)
  for (const C of [AsnDeviceDetail, AsnDeviceReplace]) assert.ok(Object.keys(C.props).includes('layout'))
})
test('不碰 C7b-2 的東西：元件裡沒有指紋列、確認、擋下重新接受、忘記、按住才送、QR 的字樣', () => {
  const code = read('../../ui/parts/device-detail.mjs').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /reaccept|confirmKnown|forgetKnown|forget\.|hold-press|holdPress|m-dv-confirm|\bqr\b|qrScan|qrShow|fpShow|fp-mark|FpMark/i)
})
