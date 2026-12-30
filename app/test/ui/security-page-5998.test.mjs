import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

globalThis.__TAURI__ = {
  core: {
    invoke: async cmd => {
      if (cmd === 'auth_status') return { signed_in: true, email: 'a@example.com' }
      if (cmd === 'auth_other_account_auto_get') return true
      return null
    },
  },
}
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { SETTING_CATS, catSummary } = await import('../../ui/lib/settings/settings-cats.mjs')
const { CAT_NEEDS, catsFor } = await import('../../ui/lib/settings/setting-needs.mjs')
const { SECURITY_ITEMS, SECURITY_KEY, SECURITY_PHONE_SECTIONS, SECURITY_SCOPE_TEXT, SECURITY_TEXT, securityAside, securityScope, trustedPhones, loginOkShown } = await import('../../ui/lib/settings/security.mjs')
const { AsnDeviceDesk } = await import('../../ui/parts/device-desk.mjs')
const { TEXT: KNOWN } = await import('../../ui/lib/device/known-peers.mjs')
const { capsDesktop } = await import('../../ui/shells/caps-desktop.mjs')
const { capsAndroid } = await import('../../ui/shells/caps-android.mjs')
const { capsWeb } = await import('../../ui/shells/caps-web.mjs')
const { SECTION_TEXT, SETTINGS_CAT } = await import('../../../build/linux-desktop-check.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const textOf = m => m.container.textContent
const switches = m => m.findAll('button.asn-toggle[role=switch]')
const switchOf = (m, label) => switches(m).find(e => e.getAttribute('aria-label') === label)
const labels = m => switches(m).map(e => e.getAttribute('aria-label'))

const PHONE = { key: 'P1', label: '阿白的手機', phone: true, self: false, hidden: false, removed: false }
const OLD_PC = { key: 'W1', label: '舊電腦', phone: false, self: false, hidden: false, removed: false }
const BRIDGE = { remoteLaunch: true, mobileView: true, permPhone: false, autoResume: true, busy: false, error: '' }
const stOf = (over = {}) => ({
  devices: [{ key: 'ME', label: '這台', self: true, phone: false }, PHONE, OLD_PC], myAccounts: null,
  bridge: BRIDGE, accounts: { list: [], current: null, busy: false, msg: '', allowSwitch: true },
  known: { peers: [{ node: 'P1', fingerprint: 'ab', loginOk: false }, { node: 'W1', fingerprint: 'cd', loginOk: false }], busy: false },
  closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null,
  launch: { tools: [], checking: false, maxPerHour: 6, claudeRemoteControl: false, cwdList: ['C:\\work'], cwdSuggest: [], cwdMsg: '', msg: '' }, ...over,
})
const mount = (catKey, over, props = {}) => mountComponent(SettingsPanel, { st: stOf(over), catKey, meAv: '', ...props })
const LOGIN_OK_P1 = `${KNOWN.loginOk}：${PHONE.label}`
const SEVEN = ['允許我的其他設備替你的電腦開新夥伴', '允許移動設備查看終端', SECURITY_TEXT.remoteControl, SECURITY_TEXT.permPhone, SECURITY_TEXT.allowSwitch, LOGIN_OK_P1]

test('#5998 設定有「安全性」一類，電腦、手機、網頁都有；七項加「傳圖時保留位置」與「網頁自動登出」；資料夾、上限、手機登入標「僅限這台電腦」，其他標「全帳號」', () => {
  const cat = SETTING_CATS.find(c => c.key === SECURITY_KEY)
  assert.ok(cat, '設定分類裡要有安全性')
  assert.equal(cat.title, '安全性')
  assert.deepEqual(CAT_NEEDS['cat.security'], [])
  for (const caps of [capsDesktop, capsAndroid, capsWeb]) assert.ok(catsFor(caps, SETTING_CATS.map(c => c.key)).includes(SECURITY_KEY))
  assert.equal(SECURITY_ITEMS.length, 10)
  assert.deepEqual(SECURITY_ITEMS.flatMap(i => i.ops).sort(), ['acct-allow-switch', 'app.photo-location', 'app.screen-reading', 'app.web-idle', 'bridge-launch', 'bridge-mobile-view', 'bridge-perm-phone', 'known-login-ok', 'launch-cwd-add', 'launch-cwd-remove', 'launch-cwd-suggest', 'launch-max', 'launch-remote-control'])
  const LOCAL = ['known-login-ok', 'launch-cwd-add', 'launch-cwd-remove', 'launch-cwd-suggest', 'launch-max']
  for (const i of SECURITY_ITEMS) for (const op of i.ops) assert.equal(securityScope(op), LOCAL.includes(op) ? SECURITY_SCOPE_TEXT.local : SECURITY_SCOPE_TEXT.account, op)
  assert.equal(SECURITY_SCOPE_TEXT.account, '全帳號')
  assert.equal(SECURITY_SCOPE_TEXT.local, '僅限這台電腦')
  assert.equal(securityScope('closeTo'), '', '不在安全性頁的項目不標')
  assert.equal(securityAside(['launch-cwd-add', 'launch-max']), SECURITY_SCOPE_TEXT.local, '#6287 整段都是僅限這台電腦，標在區段標題右邊')
  assert.equal(securityAside(['bridge-launch', 'launch-max']), '', '#6287 一段裡範圍不一樣時，區段標題不標')
  assert.equal(securityAside([]), '')
  assert.equal(catSummary(SECURITY_KEY), SECURITY_TEXT.summary)
  assert.equal(catSummary(SECURITY_KEY, {}, { mobile: true }), SECURITY_TEXT.summary)
  for (const k of ['summary', 'remoteLaunchNote', 'mobileView', 'remoteControlNote', 'permPhoneNote', 'allowSwitch', 'allowSwitchNote', 'photoLocation', 'photoLocationNote']) assert.ok(!SECURITY_TEXT[k].includes('這台'), `#8550 ${k} 是全帳號項目，不該寫這台：${SECURITY_TEXT[k]}`)
  assert.equal(SECURITY_TEXT.allowSwitch, SECURITY_TEXT.allowSwitchPhone, '#8550 電腦與手機切換帳號說法一致')
  assert.ok(SECURITY_TEXT.loginHead.includes('這台') && SECURITY_TEXT.noPhones.includes('這台'), '#8550 本機項目照舊寫這台')
})

test('#5998 電腦的安全性頁：七項都在；全帳號的段排前面，僅限這台的段排後面，範圍標在每個區段標題右邊，不在項目底下另起一行', async () => {
  const m = mount(SECURITY_KEY)
  try {
    await settle(m)
    assert.ok(!textOf(m).includes('這頁決定你的其他設備能對這台電腦做什麼'), '頂端說明拿掉了')
    assert.equal(m.findAll('.asn-note').length, 1, '只剩每小時上限底下那句說明')
    for (const label of [...SEVEN, SECURITY_TEXT.photoLocation]) assert.ok(switchOf(m, label), `少了「${label}」`)
    assert.ok(m.find('section[aria-label="可以開新夥伴的資料夾"]'), '資料夾清單搬進來了')
    assert.ok(m.find('input[type="number"][min="1"][max="20"]'), '每小時上限搬進來了')
    assert.ok(textOf(m).includes('C:\\work'))
    const asides = m.findAll('.asn-sec-title').map(h => [h.childNodes[0].textContent.trim(), h.querySelector('.asn-sec-aside')?.textContent ?? ''])
    assert.deepEqual(asides, [[SECURITY_TEXT.photoHead, '全帳號'], [SECURITY_TEXT.readingHead, '全帳號'], [SECURITY_TEXT.launchHead, '全帳號'], [SECURITY_TEXT.viewHead, '全帳號'], [SECURITY_TEXT.switchHead, '全帳號'], [SECURITY_TEXT.webIdleHead, '全帳號'], [SECURITY_TEXT.limitsHead, '僅限這台電腦'], [SECURITY_TEXT.loginHead, '僅限這台電腦']])
    assert.equal(m.findAll('small').filter(e => ['僅限這台電腦', '全帳號'].includes(e.textContent) && !e.classList.contains('asn-sec-aside')).length, 0, '項目底下不再另起一行寫範圍')
    assert.ok(!switchOf(m, `${KNOWN.loginOk}：${OLD_PC.label}`), '沒開過的電腦不列（跟設備頁同一條規則）')
  } finally { m.unmount() }
})

test('#5998 允許開新夥伴、查看終端不在「視窗與系統匣」；資料夾與上限不在舊的啟動設定鍵打開的頁', async () => {
  const w = mount('window')
  try {
    assert.ok(!switchOf(w, '允許我的其他設備替你的電腦開新夥伴'), '允許開新夥伴已搬走')
    assert.ok(!switchOf(w, '允許移動設備查看終端'), '允許查看終端已搬走')
    assert.ok(switchOf(w, '電腦重開後自動接回夥伴'), '同一段其他項目還在')
  } finally { w.unmount() }
  const l = mount('launch')
  try {
    assertNoEl(l.container, 'section[aria-label="可以開新夥伴的資料夾"]', '資料夾清單已搬走')
    assertNoEl(l.container, 'input[type="number"]', '每小時上限已搬走')
    assert.ok(!textOf(l).includes('安全限制'))
  } finally { l.unmount() }
})

test('#5998 Linux 桌面檢查打開的那一類設定頁，看得到它等的那一句（搬走的項目不能再拿來等）', async () => {
  const m = mount(SETTINGS_CAT)
  try {
    await settle(m)
    const leaf = [...m.container.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === SECTION_TEXT)
    assert.ok(leaf, `「${SETTINGS_CAT}」頁找不到「${SECTION_TEXT}」`)
    assert.ok(!SEVEN.includes(SECTION_TEXT), '不能等已搬到安全性頁的項目')
  } finally { m.unmount() }
})

test('#5998 遠端控制與權限框：進階設定 Claude 與安全性頁兩處都在、值相同、按了送同一個指令', async () => {
  const over = { launch: { ...stOf().launch, claudeRemoteControl: true }, bridge: { ...BRIDGE, permPhone: true } }
  const adv = mount('advanced:claude', over)
  const sec = mount(SECURITY_KEY, over)
  try {
    await settle(adv); await settle(sec)
    for (const label of [SECURITY_TEXT.remoteControl, SECURITY_TEXT.permPhone]) {
      const a = switchOf(adv, label), s = switchOf(sec, label)
      assert.ok(a && s, label)
      assert.equal(a.getAttribute('aria-checked'), 'true', label)
      assert.equal(s.getAttribute('aria-checked'), 'true', label)
      await adv.trigger(a, 'click')
      await sec.trigger(s, 'click')
    }
    const pick = m => m.emitted('act').filter(([op]) => op === 'launch-remote-control' || op === 'bridge-perm-phone')
    assert.deepEqual(pick(adv), [['launch-remote-control', false], ['bridge-perm-phone', false]])
    assert.deepEqual(pick(sec), pick(adv))
    assert.ok(!textOf(adv).includes(SECURITY_TEXT.remoteControlNote) && !textOf(adv).includes(SECURITY_TEXT.permPhoneNote), '長說明收進說明鈕（#6337）')
    for (const label of [SECURITY_TEXT.permPhone, SECURITY_TEXT.remoteControl]) {
      await adv.trigger(adv.findAll('button.asn-help').find(b => b.getAttribute('aria-label') === label + '說明'), 'click')
    }
    assert.ok(textOf(adv).includes(SECURITY_TEXT.remoteControlNote) && textOf(adv).includes(SECURITY_TEXT.permPhoneNote), '點說明鈕看得到講全的說明（#2439）')
  } finally { adv.unmount(); sec.unmount() }
})

test('#7227 設備詳情頁的「信任」：切換失敗在開關下面說原因，別台的不顯示', () => {
  for (const [node, want] of [['P1', '操作沒有成功，請稍後再試。'], ['P2', undefined]]) {
    const m = mountComponent(AsnDeviceDesk, { dev: PHONE, known: { id: 'P1', loginOk: false }, knownSt: { busy: false, loginFail: { id: node, text: '操作沒有成功，請稍後再試。' } } })
    assert.equal(m.find('.asn-status')?.textContent.trim(), want)
    m.unmount()
  }
})

test('#5998 切換帳號與手機替這台登入：設備頁與安全性頁兩處都在、按了送同一個指令與同樣的值', async () => {
  const desk = mountComponent(AsnDeviceDesk, { dev: { key: 'ME', self: true }, accounts: { allowSwitch: true, msg: '' } })
  const phone = mountComponent(AsnDeviceDesk, { dev: PHONE, known: { id: 'P1', loginOk: false }, knownSt: { busy: false } })
  const sec = mount(SECURITY_KEY)
  try {
    await settle(sec)
    await desk.trigger(switchOf(desk, SECURITY_TEXT.allowSwitch), 'click')
    await sec.trigger(switchOf(sec, SECURITY_TEXT.allowSwitch), 'click')
    await phone.trigger(switchOf(phone, KNOWN.loginOk), 'click')
    await sec.trigger(switchOf(sec, LOGIN_OK_P1), 'click')
    const secActs = sec.emitted('act')
    assert.deepEqual(secActs, [...desk.emitted('act'), ...phone.emitted('act')])
    assert.deepEqual(secActs, [['acct-allow-switch', false], ['known-login-ok', { node: 'P1', on: true }]])
  } finally { desk.unmount(); phone.unmount(); sec.unmount() }
})

test('#5998 允許手機登入列的規則只有一份：設備頁與安全性頁用同一個判斷', () => {
  assert.equal(loginOkShown(PHONE, { loginOk: false }), true)
  assert.equal(loginOkShown(OLD_PC, { loginOk: false }), false)
  assert.equal(loginOkShown(OLD_PC, { loginOk: true }), true, '開過的不論是不是手機都要看得到、關得掉')
  assert.equal(loginOkShown(PHONE, null), false)
  const rows = trustedPhones(stOf().devices, { P1: { id: 'P1', loginOk: false }, W1: { id: 'W1', loginOk: true } })
  assert.deepEqual(rows.map(r => r.dev.key), ['P1', 'W1'])
})

test('#5998 讀不到這台的橋設定時，安全性頁原位寫讀不到，不整塊消失；沒有手機時寫空狀態', async () => {
  const m = mount(SECURITY_KEY, { bridge: null, known: { peers: [], busy: false } })
  try {
    await settle(m)
    assert.ok(m.findAll('.asn-status').some(e => e.textContent.includes('暫時讀不到這台電腦的設定。')))
    assert.ok(switchOf(m, SECURITY_TEXT.remoteControl), '遠端控制讀的是啟動偏好，照樣在')
    assert.ok(textOf(m).includes(SECURITY_TEXT.noPhones))
  } finally { m.unmount() }
})

test('#5998 手機與網頁的安全性頁：同一份畫面；手機另有五項全帳號開關（#7017），網頁只有「傳圖時保留位置」和「選項畫面智慧解讀」（只能看），各寫剩下的去哪裡改', async () => {
  const PHONE_LABELS = SECURITY_PHONE_SECTIONS.flatMap(sec => sec.rows.map(r => r.label))
  for (const [props, want, note] of [[{ phone: true, caps: capsAndroid }, [SECURITY_TEXT.photoLocation, SECURITY_TEXT.screenReading, ...PHONE_LABELS], SECURITY_TEXT.phoneNote], [{ caps: capsWeb, webLock: true }, [SECURITY_TEXT.photoLocation, SECURITY_TEXT.screenReading], SECURITY_TEXT.webNote]]) {
    const m = mount(SECURITY_KEY, { bridge: undefined, launch: undefined }, props)
    try {
      await settle(m)
      assert.ok(textOf(m).includes(note), note)
      assert.ok(!textOf(m).includes('其他項目請到電腦 ASN 的設定裡改'), '不再叫人到電腦改這五項')
      assert.ok(!textOf(m).includes('這頁決定你的其他設備能對這台電腦做什麼'), '手機與網頁也不再有頂端說明')
      assert.deepEqual(labels(m), want)
    } finally { m.unmount() }
  }
})
