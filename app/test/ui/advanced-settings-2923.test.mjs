// #2923：設定的「進階設定」——只跟某一家 AI 有關的設定集中在這裡，一家一頁。
// 守：分類位置與清單、五家都點得進去、Claude／pi 的項目搬過來（錯誤、變灰、忙碌跟著搬）、原位置拿掉、手機多一層而返回鍵回清單。
// 電腦掛真的 SettingsPanel（指令走假的 __TAURI__）；手機拿 m.html 裡真的那一段標籤掛起來。
// 斷言只拿字串與布林比，不要把畫面節點交給 assert：斷言失敗時 Node 會展開整棵假 DOM 組訊息，記憶體吃到幾十 GB。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'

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
const { panelItem, panelTitle } = await import('../../ui/lib/settings/panels.mjs')
const { ADVANCED_TEXT, ADVANCED_VENDORS } = await import('../../ui/lib/settings/advanced.mjs')
const { OTHER_ACCOUNT_AUTO_LABEL } = await import('../../ui/lib/settings/other-account-auto.mjs')
const { piSetupView, PI_SETUP_TEXT } = await import('../../ui/lib/launch/pi-setup.mjs')
const { AsnAdvancedSettings } = await import('../../ui/parts/advanced-settings.mjs')
const { AsnOtherAccountAuto } = await import('../../ui/parts/other-account-auto.mjs')
const { AsnNote } = await import('../../ui/lib/core/ui-kit.mjs')
const { MOBILE_SETTING_KEYS } = await import('../../ui/lib/mobile/mobile-settings.mjs')
const { PAGE_TAB, pageIcon, pageLayers, pageTabName, settingPage } = await import('../../ui/lib/mobile/mobile-fourth.mjs')
const { createMobileNav, pageTitle } = await import('../../ui/lib/mobile/mobile-nav.mjs')
const { initialNav } = await import('../../ui/lib/mobile/mobile.mjs')

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const has = (m, sel) => m.find(sel) !== null
const textOf = m => m.container.textContent
const boxOf = (m, label) => m.find(`input[aria-label="${label}"]`)
const switchOf = (m, label) => m.findAll('button.asn-toggle[role=switch]').find(e => e.getAttribute('aria-label') === label)
const buttonTexts = m => m.findAll('button').map(b => b.textContent.trim())

const BRIDGE = { compactHandoff: true, compactN: 4, compactQuotaPct: 98, screenWatch: false, permPhone: true, autoResume: true, remoteLaunch: true, busy: false, error: '' }
const MOD = { state: 'installed', version: '1.2.3' }
const PI_ON = piSetupView({ pi: true, ext: true, installed: true, stale: 0, auto: true })
const stOf = (over = {}) => ({
  devices: [], myAccounts: null, bridge: BRIDGE, accounts: { list: [], current: null, busy: false, msg: '', mod: MOD }, piSetup: PI_ON,
  closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null,
  launch: { tools: [], maxPerHour: 6, cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '' }, ...over,
})
const desk = (catKey, over) => mountComponent(SettingsPanel, { st: stOf(over), catKey, meAv: '' })
const CLAUDE_BOXES = ['壓縮', '夥伴卡住時跳提示', '權限框傳到其他設備']

test('#2923 分類排在「帳號」後面、手機也有；各家與副標照定案', () => {
  const keys = SETTING_CATS.map(c => c.key)
  assert.equal(keys.indexOf('advanced'), keys.indexOf('accounts') + 1)
  assert.equal(MOBILE_SETTING_KEYS.indexOf('advanced'), MOBILE_SETTING_KEYS.indexOf('accounts') + 1)
  assert.equal(catSummary('advanced'), '各家 AI 的專屬設定')
  assert.deepEqual(ADVANCED_VENDORS.map(v => [v.title, v.sub]), [['Claude', '換帳號、交接、提示、外掛'], ['Codex', '無專屬設定'], ['Gemini', '無專屬設定'], ['Grok', '無專屬設定'], ['pi', '與 ASN 互通']])
  assert.equal(panelTitle('setting', 'advanced'), '設定：進階設定')
  assert.equal(panelTitle('setting', 'advanced:claude'), '設定：Claude')
  assert.equal(panelItem('setting', 'advanced:nope'), null, '認不得的家不開')
})

test('#2923 電腦清單：五家都有「詳情」，按了請樞紐開那一家', async () => {
  const m = desk('advanced')
  try {
    assert.deepEqual(m.findAll('li.dv-row[data-adv]').map(li => li.getAttribute('data-adv')), ['claude', 'codex', 'gemini', 'grok', 'pi'])
    for (const v of ADVANCED_VENDORS) await m.trigger(m.find(`li[data-adv="${v.key}"] button`), 'click')
    assert.deepEqual(m.emitted('act'), ADVANCED_VENDORS.map(v => ['open-setting', `advanced:${v.key}`]))
  } finally { m.unmount() }
})

test('#2923 電腦：沒有專屬設定的三家寫「尚無相關設定」，上方返回清單', async () => {
  for (const key of ['codex', 'gemini', 'grok']) {
    const m = desk(`advanced:${key}`)
    try {
      assert.ok(textOf(m).includes('尚無相關設定'), key)
      assert.equal(has(m, 'input'), false, `${key} 沒有任何開關`)
      assert.equal(m.find('button.dv-back').textContent.trim(), '‹ 進階設定')
      await m.trigger(m.find('button.dv-back'), 'click')
      assert.deepEqual(m.emitted('act'), [['open-setting', 'advanced']])
    } finally { m.unmount() }
  }
})

test('#2923 電腦 Claude 頁：換帳號開關、這台電腦三項、外掛狀態都在，改了照原本的指令送', async () => {
  const m = desk('advanced:claude')
  try {
    await settle(m)
    assert.ok(switchOf(m, OTHER_ACCOUNT_AUTO_LABEL) !== undefined)
    assert.ok(textOf(m).includes(ADVANCED_TEXT.thisComputer))
    assert.equal(switchOf(m, '壓縮').getAttribute('aria-checked'), 'true')
    assert.equal(boxOf(m, '壓縮幾次').value, '4')
    assert.equal(boxOf(m, '總額度用到幾趴以前仍自動交接').value, '98', '#3915 總額度門檻在進階設定 Claude，預設 98')
    assert.equal(switchOf(m, '夥伴卡住時跳提示').getAttribute('aria-checked'), 'false')
    assert.equal(switchOf(m, '權限框傳到其他設備').getAttribute('aria-checked'), 'true')
    const off = desk('advanced:claude', { bridge: { ...BRIDGE, permPhone: false } })
    try { assert.equal(switchOf(off, '權限框傳到其他設備').getAttribute('aria-checked'), 'false', '開關值跟著這台的設定') } finally { off.unmount() }
    assert.ok(textOf(m).includes('夥伴停著等你選的時候，你的手機和其他電腦開著 ASN 會跳出同一個框，可以直接在那裡回答。'), '這個開關管哪些設備能代你回答，不能只講手機（#2439）')
    assert.ok(textOf(m).includes('裡面可能有指令、路徑、帳號信箱或計畫內容。'), '傳出去的東西要講全：換帳號畫面會帶帳號信箱，計畫核准會帶整份計畫（#2439）')
    assert.ok(textOf(m).includes('上面的「換帳號後自動選繼續」開著時'), '說明裡的位置跟著改')
    assert.ok(!textOf(m).includes('帳號頁的'))
    assert.equal(m.find('section[aria-label="Claude 外掛"] small').textContent, '已安裝 v1.2.3，ASN 更新時會一起更新')
    await m.trigger(switchOf(m, '壓縮'), 'click')
    await m.trigger(boxOf(m, '壓縮幾次'), 'change', { value: '5' })
    await m.trigger(boxOf(m, '總額度用到幾趴以前仍自動交接'), 'change', { value: '90' })
    await m.trigger(switchOf(m, '夥伴卡住時跳提示'), 'click')
    await m.trigger(switchOf(m, '權限框傳到其他設備'), 'click')
    assert.deepEqual(m.emitted('act'), [['bridge-compact', false], ['bridge-compact-n', 5], ['bridge-compact-quota', 90], ['bridge-screen-watch', true], ['bridge-perm-phone', false]])
  } finally { m.unmount() }
})

test('#2923 電腦 Claude 頁：忙碌時變灰、失敗原因看得到；讀不到這台的設定要說，不能整塊不見', () => {
  const busy = desk('advanced:claude', { bridge: { ...BRIDGE, busy: true, error: '沒有存成功，請稍後再試' } })
  try {
    for (const label of CLAUDE_BOXES) assert.equal(switchOf(busy, label).disabled, true, label)
    assert.equal(boxOf(busy, '壓縮幾次').disabled, true, '壓縮幾次')
    assert.equal(boxOf(busy, '總額度用到幾趴以前仍自動交接').disabled, true, '總額度門檻')
    assert.ok(textOf(busy).includes('沒有存成功，請稍後再試'))
  } finally { busy.unmount() }
  const none = desk('advanced:claude', { bridge: null })
  try {
    assert.equal(switchOf(none, '夥伴卡住時跳提示'), undefined)
    assert.ok(textOf(none).includes('暫時讀不到這台電腦的設定。'))
  } finally { none.unmount() }
})

test('#2923 電腦 pi 頁：原本的互通區塊與按鈕；狀態讀不到要說', async () => {
  const on = desk('advanced:pi')
  try {
    assert.ok(textOf(on).includes(PI_SETUP_TEXT.on))
    await on.trigger(on.findByText(PI_SETUP_TEXT.remove), 'click')
    assert.deepEqual(on.emitted('act'), [['pi-setup-remove', undefined]])
  } finally { on.unmount() }
  const none = desk('advanced:pi', { piSetup: null })
  try {
    assert.ok(textOf(none).includes('暫時讀不到 pi 的狀態。'))
  } finally { none.unmount() }
})

test('#2923 原位置拿掉：視窗與系統匣沒有那三項、啟動設定沒有外掛與互通（其他項目照舊）', () => {
  const win = desk('window')
  try {
    for (const label of CLAUDE_BOXES) assert.equal(boxOf(win, label) !== null || switchOf(win, label) !== undefined, false, label)
    assert.ok(win.find('button[aria-label="電腦重開後自動接回夥伴"]') !== null)
  } finally { win.unmount() }
  const launch = desk('launch')
  try {
    assert.equal(has(launch, 'section[aria-label="Claude 外掛"]'), false)
    assert.equal(has(launch, 'section[aria-label="pi 與 ASN 互通"]'), false)
    assert.ok(!textOf(launch).includes('外掛與互通'))
    assert.ok(textOf(launch).includes('安全限制'))
  } finally { launch.unmount() }
})

// ---- 手機：m.html 裡真的那一段 ----
const HTML = read('ui/pages/m/m.html')
const BLOCK = /<asn-advanced-settings [\s\S]*?<\/asn-advanced-settings>/.exec(HTML)?.[0] ?? ''
const phone = vendor => {
  const opened = []
  const Host = {
    components: { AsnAdvancedSettings, AsnOtherAccountAuto, AsnNote },
    setup: () => ({ advancedLayout: 'stack', advVendor: vendor, openAdvanced: v => opened.push(v), acct: { signed_in: true }, autoOn: true, autoBusy: false, autoMsg: '', toggleAuto: () => {}, ADVANCED_TEXT }),
    template: `<div>${BLOCK}</div>`,
  }
  return { opened, m: mountComponent(Host) }
}

test('#2923 手機清單與各家頁：Claude 只有帳號層那一項，pi 寫去哪裡設定，其餘「尚無相關設定」', async () => {
  assert.ok(BLOCK, '前提：m.html 有進階設定這一段')
  const list = phone('')
  try {
    assert.deepEqual(list.m.findAll('li.m-dv-row[data-adv]').map(li => li.getAttribute('data-adv')), ['claude', 'codex', 'gemini', 'grok', 'pi'])
    await list.m.trigger(list.m.find('li[data-adv="pi"] button'), 'click')
    assert.deepEqual(list.opened, ['pi'])
  } finally { list.m.unmount() }
  const claude = phone('claude').m
  try {
    assert.equal(claude.findAll('button[role="switch"]').length, 1, '手機只有換帳號那一個開關')
    assert.equal(claude.find('button[role="switch"]').textContent.trim(), OTHER_ACCOUNT_AUTO_LABEL)
    assert.ok(textOf(claude).includes('其他項目請在各台電腦上設定。'))
    assert.equal(claude.findAll('button:not([role="switch"])').length, 0, '返回鈕在內頁標頭，內容裡不重複')
  } finally { claude.unmount() }
  const pi = phone('pi').m
  try {
    assert.ok(textOf(pi).includes('與 ASN 互通'))
    assert.ok(textOf(pi).includes('請在各台電腦上設定。'))
  } finally { pi.unmount() }
  const codex = phone('codex').m
  try { assert.deepEqual(buttonTexts(codex), []); assert.ok(textOf(codex).includes('尚無相關設定')) } finally { codex.unmount() }
})

test('#2923 手機：某一家是清單上面多一層，系統返回鍵回清單、再按才離開內頁', () => {
  const entries = [initialNav()]
  let idx = 0
  const queue = []
  const history = {
    pushState(s) { entries.splice(idx + 1); entries.push(structuredClone(s)); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = structuredClone(s) },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const nav = { ...initialNav() }, st = { fourth: null }
  const r = createMobileNav({ history, nav, st })
  const press = () => { history.back(); while (queue.length) { idx = Math.max(0, idx + queue.shift()); r.onPop(structuredClone(entries[idx])) } }

  const claude = settingPage('advanced:claude')
  assert.deepEqual(pageLayers(claude), [settingPage('advanced'), claude])
  assert.equal(settingPage('advanced:nope'), null)
  assert.equal(pageTitle(claude), 'Claude')
  assert.equal(pageTabName(claude), '進階設定', '分頁字維持「進階設定」')
  assert.equal(pageTabName(settingPage('advanced')), '', '清單照標題')
  assert.equal(pageIcon(claude), 'advanced')

  r.openPage(settingPage('advanced'))
  r.pushLayer(claude)
  assert.equal(st.fourth.page.cat, 'advanced:claude')
  press()
  assert.equal(nav.tab, PAGE_TAB)
  assert.equal(st.fourth.page.cat, 'advanced', '返回鍵回各家清單')
  press()
  assert.notEqual(nav.tab, PAGE_TAB, '清單再返回才離開內頁')
})

test('#2923 手機接線：清單點一家走 pushLayer；分頁字用 pageTabName', () => {
  assert.match(read('ui/pages/m/use-peers-settings.mjs'), /const openAdvanced = vendor => fourthNav\.pushLayer\(settingPage\(advancedKey\(vendor\)\)\)/)
  assert.match(read('ui/pages/m/use-chats.mjs'), /tabLabelOf\(t, pageTabName\(fourthPage\.value\) \|\| fourthTitle\.value\)/)
  assert.match(read('ui/pages/m/m.js'), /app\.component\('AsnAdvancedSettings', AsnAdvancedSettings\)/)
})

test('#2923 電腦接線：打開「進階設定 → pi」時重查一次 pi 的狀態', () => {
  const js = read('ui/pages/list/list.js')
  assert.match(js, /const settingShown = k => \{[\s\S]{0,500}?if \(advancedVendorOf\(k\) === 'pi'\) void loadPiSetup\(\)/)
  assert.match(js, /watch\(\(\) => ui\.panel\.setting, settingShown, \{ immediate: true \}\)/)
})

test('#2923 引導頁指的補做位置是「進階設定」', async () => {
  const { CONNECT_TEXT } = await import('../../ui/lib/launch/connect-tools.mjs')
  assert.ok(CONNECT_TEXT.hint.includes('「設定 → 進階設定」'), CONNECT_TEXT.hint)
})
