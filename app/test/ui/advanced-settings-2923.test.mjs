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
const { narrowPageTitle, narrowPanelProps } = await import('../../ui/lib/roster/narrow-settings.mjs')
const { MOBILE_SETTING_KEYS } = await import('../../ui/lib/mobile/mobile-settings.mjs')
const { pageIcon, pageLayers, pageTabName, settingPage } = await import('../../ui/lib/mobile/mobile-fourth.mjs')
const { createNarrowFourth, narrowFourthState } = await import('../../ui/lib/roster/narrow-fourth.mjs')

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
  assert.equal(catSummary('advanced'), '各家 AI 的安裝、登入與專屬設定', '#5998 工具清單搬進各家')
  assert.deepEqual(ADVANCED_VENDORS.map(v => [v.title, v.sub]), [['Claude', '換帳號、交接、提示、外掛'], ['Codex', '命令列工具的安裝與登入'], ['Gemini', '命令列工具的安裝與登入'], ['Grok', '命令列工具的安裝與登入'], ['pi', '與 ASN 互通']])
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

test('#2923 電腦：沒有專屬設定的三家只有工具那一列（#5998），沒有開關，上方返回清單', async () => {
  for (const key of ['codex', 'gemini', 'grok']) {
    const m = desk(`advanced:${key}`, { launch: { ...stOf().launch, tools: [{ id: key, label: key, installed: false, installHint: '先安裝' }] } })
    try {
      assert.equal(m.findAll('.launch-set .asn-row').length, 1, key)
      assert.ok(!textOf(m).includes(ADVANCED_TEXT.phoneTools), key)
      assert.equal(has(m, 'input'), false, `${key} 沒有任何開關`)
      assert.equal(m.find('button.dv-back').textContent.trim(), '‹ 進階設定')
      await m.trigger(m.find('button.dv-back'), 'click')
      assert.deepEqual(m.emitted('act'), [['open-setting', 'advanced']])
    } finally { m.unmount() }
  }
})

test('#2923 電腦 Claude 頁：換帳號開關、自動交接與提示三項、外掛狀態都在，改了照原本的指令送', async () => {
  const m = desk('advanced:claude')
  try {
    await settle(m)
    assert.ok(switchOf(m, OTHER_ACCOUNT_AUTO_LABEL) !== undefined)
    assert.ok(textOf(m).includes(ADVANCED_TEXT.handoff))
    assert.ok(textOf(m).includes(ADVANCED_TEXT.scopeLocal))
    assert.equal(switchOf(m, '壓縮').getAttribute('aria-checked'), 'true')
    assert.equal(boxOf(m, '壓縮幾次').value, '4')
    assert.equal(boxOf(m, '總額度用到幾趴以前仍自動交接').value, '98', '#3915 總額度門檻在進階設定 Claude，預設 98')
    assert.equal(switchOf(m, '夥伴卡住時跳提示').getAttribute('aria-checked'), 'false')
    assert.equal(switchOf(m, '權限框傳到其他設備').getAttribute('aria-checked'), 'true')
    const off = desk('advanced:claude', { bridge: { ...BRIDGE, permPhone: false } })
    try { assert.equal(switchOf(off, '權限框傳到其他設備').getAttribute('aria-checked'), 'false', '開關值跟著這台的設定') } finally { off.unmount() }
    assert.ok(!textOf(m).includes('夥伴停著等你選的時候'), '長說明收進說明鈕，列上不直接顯示（#6337）')
    assert.ok(m.findAll('button.asn-help').length >= 4, '長說明都有說明鈕（#6337）')
    for (const label of ['權限框傳到其他設備說明', '夥伴卡住時跳提示說明']) {
      const help = m.findAll('button.asn-help').find(b => b.getAttribute('aria-label') === label)
      assert.ok(help, label)
      await m.trigger(help, 'click')
    }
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

test('#8029 進階設定的數字框清空就離開：維持原本的數字，不送出；打超過範圍的照舊拉回範圍內', async () => {
  for (const [label, op, was, over, kept] of [['壓縮幾次', 'bridge-compact-n', '4', '30', 10], ['總額度用到幾趴以前仍自動交接', 'bridge-compact-quota', '98', '7', 50]]) {
    const m = desk('advanced:claude')
    try {
      const sent = () => (m.emitted('act') ?? []).filter(([k]) => k === op)
      for (const blank of ['', '  ', was]) await m.trigger(boxOf(m, label), 'change', { value: blank })
      assert.deepEqual(sent(), [], label)
      assert.equal(boxOf(m, label).value, was, label)
      await m.trigger(boxOf(m, label), 'change', { value: over })
      assert.deepEqual(sent(), [[op, kept]], label)
    } finally { m.unmount() }
  }
})

test('#8029 進階設定的數字框打到一半，背景更新重畫，打的字還在；離開才存', async () => {
  let st
  const m = mountComponent(SettingsPanel, V => ({ st: st = V.reactive(stOf()), catKey: 'advanced:claude', meAv: '' }))
  const again = over => { st.bridge = { ...BRIDGE, ...over }; return m.nextTick() }
  try {
    const box = () => boxOf(m, '總額度用到幾趴以前仍自動交接')
    await m.trigger(box(), 'input', { value: '8' })
    await again({ screenWatch: true })
    assert.equal(box().value, '8')
    await again({ compactQuotaPct: 70 })
    assert.equal(box().value, '8')
    await m.trigger(box(), 'change', { value: '88' })
    assert.deepEqual((m.emitted('act') ?? []).filter(([k]) => k === 'bridge-compact-quota'), [['bridge-compact-quota', 88]])
    assert.equal(box().value, '70')
    await m.trigger(box(), 'input', { value: '9' })
    await m.trigger(box(), 'blur')
    assert.equal(box().value, '70')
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

test('#2923 原位置拿掉：視窗與系統匣沒有那三項；啟動設定整類拿掉（#5998），舊鍵開進階設定清單', () => {
  const win = desk('window')
  try {
    for (const label of CLAUDE_BOXES) assert.equal(boxOf(win, label) !== null || switchOf(win, label) !== undefined, false, label)
    assert.ok(switchOf(win, '電腦重開後自動接回夥伴') !== undefined)
  } finally { win.unmount() }
  const launch = desk('launch')
  try {
    assert.deepEqual(launch.findAll('li.dv-row[data-adv]').map(li => li.getAttribute('data-adv')), ['claude', 'codex', 'gemini', 'grok', 'pi'])
    assert.equal(has(launch, '.launch-set'), false)
  } finally { launch.unmount() }
})

const phone = async vendor => {
  const m = mountComponent(SettingsPanel, { st: stOf(), meAv: '', ...narrowPanelProps({ kind: 'setting', cat: vendor ? `advanced:${vendor}` : 'advanced' }, { phone: true }) })
  await settle(m)
  return m
}

test('#2923 手機清單與各家頁：Claude 只有帳號層那一項，pi 寫去哪裡設定，其餘寫工具狀態到各台電腦看（#5998）', async () => {
  const list = await phone('')
  try {
    assert.deepEqual(list.findAll('li.m-dv-row[data-adv]').map(li => li.getAttribute('data-adv')), ['claude', 'codex', 'gemini', 'grok', 'pi'])
    await list.trigger(list.find('li[data-adv="pi"] button'), 'click')
    assert.deepEqual(list.emitted('act'), [['open-setting', 'advanced:pi']])
  } finally { list.unmount() }
  const claude = await phone('claude')
  try {
    assert.equal(claude.findAll('button[role="switch"]').length, 1, '手機只有換帳號那一個開關')
    assert.equal(claude.find('button[role="switch"]').getAttribute('aria-label'), OTHER_ACCOUNT_AUTO_LABEL)
    assert.ok(textOf(claude).includes('其他項目請在各台電腦上設定。'))
    assert.deepEqual(claude.findAll('button:not([role="switch"])').map(b => b.className), ['asn-help'], '返回鈕在內頁標頭，內容裡只有說明鈕（#6337）')
  } finally { claude.unmount() }
  const pi = await phone('pi')
  try {
    assert.ok(textOf(pi).includes('與 ASN 互通'))
    assert.ok(textOf(pi).includes('請在各台電腦上設定。'))
  } finally { pi.unmount() }
  const codex = await phone('codex')
  try { assert.deepEqual(buttonTexts(codex), []); assert.ok(textOf(codex).includes('命令列工具的安裝與登入狀態請到各台電腦的這一頁看。')); assert.equal(has(codex, '.launch-set'), false) } finally { codex.unmount() }
})

test('#2923 手機與窄版：某一家是清單上面多一層，返回鍵回清單、再按才收起內頁', () => {
  const entries = [{ state: null }]
  let index = 0
  const queue = []
  const history = {
    get state() { return entries[index].state },
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const st = narrowFourthState()
  const ctl = createNarrowFourth({ history, st, isNarrow: () => true, column: () => 'list', showList: () => {} })
  const press = () => { history.back(); while (queue.length) { index = Math.max(0, index + queue.shift()); ctl.onPop(entries[index].state) } }

  const claude = settingPage('advanced:claude')
  assert.deepEqual(pageLayers(claude), [settingPage('advanced'), claude])
  assert.equal(settingPage('advanced:nope'), null)
  assert.equal(narrowPageTitle(claude, { phone: true }), 'Claude')
  assert.equal(pageTabName(claude), '進階設定', '分頁字維持「進階設定」')
  assert.equal(pageTabName(settingPage('advanced')), '', '清單照標題')
  assert.equal(pageIcon(claude), 'advanced')

  assert.equal(ctl.open(settingPage('advanced')), true)
  ctl.pushLayer(claude)
  assert.equal(st.fourth.page.cat, 'advanced:claude')
  press()
  assert.deepEqual([st.viewing, st.fourth?.page.cat], [true, 'advanced'], '返回鍵回各家清單')
  press()
  assert.deepEqual([st.viewing, st.fourth], [false, null], '清單再返回才收起內頁')
})

test('#2923 手機接線：清單點一家走 pushLayer；分頁字用 pageTabName', () => {
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /@open="v => act\('open-setting', advancedKey\(v\)\)"/)
  assert.match(read('ui/lib/roster/narrow-settings-view.mjs'), /if \(narrowStepsBack\(page\.value, next, ctx\(\)\)\) fourth\.back\(\); else fourth\.pushLayer\(next\)/)
  assert.match(read('ui/lib/roster/narrow-settings.mjs'), /page && !isNarrowOnly\(page, ctx\) \? pageTabName\(page\) : ''/)
  assert.match(read('ui/lib/roster/narrow-fourth.mjs'), /narrowPageTabName\(fourth\.page, ctx\) \|\| narrowPageTitle\(fourth\.page, ctx\)/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /components: \{[^}\n]*AsnAdvancedSettings/)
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
