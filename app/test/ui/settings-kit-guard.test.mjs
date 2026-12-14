// 設定頁搬進共用按鈕（#2105）的守門：舊按鈕不得回來、不寫死字級與間距、確認一律取消在左確定在右、危險動作是危險鈕。
// 規範：docs/畫面規範.md 第二節（按鈕）、4-1（確認一律原位）、第八節（設備列）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { accountMenuItems } from '../../ui/lib/account/quota-readers.mjs'
import { AsnAboutPanel } from '../../ui/parts/about-panel.mjs'
import { AsnProfilePanel } from '../../ui/parts/profile-panel.mjs'
import { AsnDeviceList } from '../../ui/parts/device-list.mjs'
import { AsnReleaseLog, AsnUpdatePanel, updateItems } from '../../ui/parts/update-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { aboutView } from '../../ui/lib/update/about-info.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const panel = read('../../ui/lib/settings/settings-panel.mjs')
const css = styleCss()

// ---------- 原始碼 ----------
// 「關於」頁搬進共用元件 AsnAboutPanel（#1763 C1）後，電腦設定頁的按鈕有一部分在 parts/about-panel.mjs：掃描範圍加上它的電腦版面（split）那一段。
// 手機版面（stack）那一段是名單式的列（m-row-btn，手機設定頁原本就是這樣寫，m-settings-kit-guard 只禁 m-btn），不算電腦設定頁的按鈕，另外只守「不能用舊 class」。
const aboutPanel = read('../../ui/parts/about-panel.mjs')
const aboutSplit = aboutPanel.slice(aboutPanel.indexOf('<template v-if="!stack">'), aboutPanel.indexOf('<template v-else>'))
const aboutStack = aboutPanel.slice(aboutPanel.indexOf('<template v-else>'))
const notifyPanel = read('../../ui/parts/notify-panel.mjs')   // 「提醒與聲音」（#1763 C4）也搬進共用元件：目前整頁只有勾選、沒有按鈕，按鈕總數不變（下限不動），只掃舊 class 與裸 button
const lookPanel = read('../../ui/parts/look-panel.mjs')   // 「外觀」（#1763 C3）也搬進共用元件：整頁只有單選與下拉、沒有按鈕，按鈕總數不變，只掃舊 class 與裸 button
const updatePanel = read('../../ui/parts/update-panel.mjs')   // 「更新」與版本記錄（#1763 C2）也搬進共用元件：電腦版面那一段（<template v-if="!stack"> 與 <section v-if="!stack"）
const updateSplit = updatePanel.slice(updatePanel.indexOf('<template v-if="!stack">'), updatePanel.indexOf('<template v-else>')) + updatePanel.slice(updatePanel.indexOf('<section v-if="!stack"'), updatePanel.indexOf('<div v-else class="m-card'))
const profilePanel = read('../../ui/parts/profile-panel.mjs')   // 「個人」（#1763 C5）也搬進共用元件：電腦版面那一段（<template v-if="!stack"> 到 <template v-else>），內有大頭貼的 2 顆按鈕；登入與登出在 login-panel.mjs（沒搬）
const profileSplit = profilePanel.slice(profilePanel.indexOf('<template v-if="!stack">'), profilePanel.indexOf('<template v-else>'))
const deviceListPart = read('../../ui/parts/device-list.mjs')   // 「設備列表」（#1763 C7a）：電腦版面那一段（<template v-if="!stack"> 到 <template v-else>），含列元件的電腦那一份
const deviceListSplit = deviceListPart.slice(deviceListPart.indexOf('<li v-if="!stack"'), deviceListPart.indexOf('<li v-else')) + deviceListPart.slice(deviceListPart.lastIndexOf('<template v-if="!stack">'), deviceListPart.lastIndexOf('<template v-else>'))
const detailPart = read('../../ui/parts/device-detail.mjs')   // 「設備詳情」（#1763 C7b-1）：電腦版面那一段（<section class="dv-dev" v-if="!stack" 到 <section class="m-dv-node"），按鈕一顆沒少，只是從 settings-panel 搬進元件
const deviceDetailSplit = detailPart.slice(detailPart.indexOf('<section class="dv-dev" v-if="!stack"'), detailPart.indexOf('<section class="m-dv-node"')) + '\n' + read('../../ui/parts/device-desk.mjs')// 「換新電腦」卡片（#1763 C7b-1，AsnDeviceReplace 和詳情元件同一個檔）：電腦版面那一段（<template v-if="!stack"> 到它後面的 <template v-else>），2 顆
const replaceStart = detailPart.indexOf('<template v-if="!stack">')
const deviceReplaceSplit = detailPart.slice(replaceStart, detailPart.indexOf('<template v-else>', replaceStart))
assert.ok(replaceStart > detailPart.indexOf('<section class="m-dv-node"') && deviceReplaceSplit.includes('dv-replace'), '前提：切得到「換新電腦」電腦版面那一段')
const peerPart = read('../../ui/parts/known-peers.mjs')   // 「被擋下的提示」「忘記確認框」（#1763 C7b-2a）：電腦版面那一段（AsnPeerBlocked 的 split 與 AsnForgetConfirm），按鈕一顆沒少，只是從 settings-panel 搬進元件
const peerSplit = peerPart.slice(peerPart.indexOf('<div class="dv-block"'), peerPart.indexOf('<div class="m-dv-block"')) + peerPart.slice(peerPart.indexOf('export const AsnForgetConfirm'))
assert.ok(peerSplit.includes('dv-reaccept') && peerSplit.includes('forget-cancel'), '前提：切得到被擋下與忘記確認框的電腦版面那一段')
const accountCard = read('../../ui/parts/account-card.mjs')   // 「帳號卡」（#2698）：帳號頁每台設備那一列的「切換」「重新登入」兩顆鈕從 settings-panel 搬進共用元件（電腦與手機同一份標記）
assert.ok(accountCard.includes('dv-relogin-btn') && accountCard.includes('asn-acct-devrow'), '前提：讀到的是帳號卡元件')
const accountList = read('../../ui/parts/account-list.mjs')   // 「帳號清單」（#1763 C8a）：帳號頁按廠牌分區的整塊從 settings-panel 搬進共用元件；整塊沒有按鈕（帳號卡的 2 顆已算在上面的 accountCard），這裡只掃舊 class 與裸 <button>，按鈕數與門檻 57 不變
assert.ok(accountList.includes('class="dv-my"') && accountList.includes('class="dv-accts"'), '前提：讀到的是帳號清單元件')
assert.ok(!/<asn-button[\s>]/.test(accountList), '前提：帳號清單元件本身沒有按鈕（按鈕在殼放進 card 插槽的帳號卡裡）')
const accountActionPart = read('../../ui/parts/account-action.mjs')   // 「帳號動作」（#1763 C8b）：設備列下面重新登入的確認與進度從 settings-panel 搬進共用元件；電腦版面那一段（到手機的 m-dv-setup 之前）有 3 顆共用按鈕（先不要、確認、關閉），只是換地方算
const accountActionSplit = accountActionPart.slice(accountActionPart.indexOf('<div class="dv-confirm dv-devconfirm"'), accountActionPart.indexOf('<div class="m-dv-setup"'))
assert.ok(accountActionSplit.includes('dv-prog') && accountActionSplit.includes("$emit('close')") && !accountActionSplit.includes('m-dv-'), '前提：切得到帳號動作元件的電腦版面那一段')
const DEV_ROW = { key: 'G', label: '舊電腦', self: false, online: true, hidden: false, phone: false }
const DEV_REMOVED = { count: 2, items: [{ key: 'R1', label: '可恢復', kind: 'restore' }, { key: 'R2', label: '只剩紀錄', kind: 'forget', peer: {} }] }
const deviceAuth = read('../../ui/parts/device-auth.mjs')
const panelAll =`${deviceAuth}\n${panel}\n${aboutSplit}\n${notifyPanel}\n${lookPanel}\n${updateSplit}\n${profileSplit}\n${deviceListSplit}\n${deviceDetailSplit}\n${deviceReplaceSplit}\n${accountCard}\n${accountList}\n${accountActionSplit}`   // 設定頁實際用到的畫面原始碼：settings-panel 加上共用的「關於」「提醒與聲音」「外觀」「更新」「個人」「設備列表」「設備詳情」「換新電腦」「帳號卡」「帳號清單」「帳號動作」元件（電腦版面）

test('#2105 設定頁：舊按鈕（aero-btn）與裸 <button> 都不得再出現，全部走共用按鈕', () => {
  assert.ok(aboutSplit.includes('<asn-button') && aboutStack.includes('m-row-btn'), '前提：切得到「關於」元件的兩段（電腦、手機）')
  assert.doesNotMatch(panelAll, /aero-btn/, '設定頁的按鈕不能再用舊 class')
  assert.doesNotMatch(aboutStack, /aero-btn|m-btn/, '手機版面也不能用舊按鈕 class')
  assert.doesNotMatch(panelAll, /<button[\s>]/, '設定頁不再自己寫 <button>，一律 <asn-button>')
  // 門檻不變（55）。「關於」的連結三種寫法（link／update／guide）併成元件裡一個 v-for，原始碼的 <asn-button 字樣變少，
  // 所以那一塊改算「真的畫出幾顆共用按鈕」（4 個連結＋檢視記錄＝5 顆，等於原本的連結 3 種寫法＋檢視記錄實際會畫出的按鈕）。
  const m = mountComponent(AsnAboutPanel, { about: aboutView({ deviceName: 'x' }), version: '1', layout: 'split', showLogViewer: true })
  let aboutBtns
  try { aboutBtns = m.findAll('button.asn-btn').length; assert.equal(m.findAll('button').length, aboutBtns, '「關於」畫出的按鈕全是共用按鈕（asn-btn）') } finally { m.unmount() }
  assert.equal(aboutBtns, 5)
  // 「更新」搬進 AsnUpdatePanel／AsnReleaseLog（#1763 C2）：原本 settings-panel 裡的 2 顆（立即檢查、版本記錄的重試）同樣改算真的畫出幾顆，門檻 57 不放寬
  const mu = mountComponent(AsnUpdatePanel, { items: updateItems(capsDesktop), layout: 'split', status: { tone: 'ok', head: 'x', lines: [] } })
  const ml = mountComponent(AsnReleaseLog, { log: [], note: 'x', retry: true, layout: 'split' })
  let updBtns
  try { updBtns = mu.findAll('button.asn-btn').length + ml.findAll('button.asn-btn').length; const toggles = mu.findAll('button.asn-toggle[role=switch]').length + ml.findAll('button.asn-toggle[role=switch]').length; assert.equal(toggles, 1, '「更新」正好一顆開關（自動檢查更新）'); assert.equal(mu.findAll('button').length + ml.findAll('button').length, updBtns + toggles, '「更新」畫出的按鈕全是共用按鈕或開關') } finally { mu.unmount(); ml.unmount() }
  assert.equal(updBtns, 2)
  const mpf = mountComponent(AsnProfilePanel, { layout: 'split' })
  let profBtns
  try { profBtns = mpf.findAll('button.asn-btn').length; assert.equal(mpf.findAll('button').length, profBtns + mpf.findAll('button.asn-toggle[role=switch]').length, '「個人」畫出的按鈕全是共用按鈕或共用開關（#2718）'); assert.equal(mpf.findAll('button.asn-toggle[role=switch]').length, 1, '「顯示正在聽的歌」是共用開關') } finally { mpf.unmount() }
  assert.equal(profBtns, 3)
  // 「設備列表」搬進 AsnDeviceList／AsnDeviceRow（#1763 C7a）：原本 settings-panel 裡的 4 顆（把手、詳情、恢復、忘記）同樣改算真的畫出幾顆；門檻 57 不放寬
  const mdl = mountComponent(AsnDeviceList, { layout: 'split', devs: [DEV_ROW], removed: DEV_REMOVED })
  let devBtns
  try { devBtns = mdl.findAll('button.asn-btn').length; assert.equal(mdl.findAll('button').length, devBtns, '「設備列表」畫出的按鈕全是共用按鈕') } finally { mdl.unmount() }
  assert.equal(devBtns, 4)
  // 「設備詳情」「換新電腦」搬進 AsnDeviceDetail／AsnDeviceReplace（#1763 C7b-1）：兩段的 <asn-button 字樣一個一個照舊（沒有 v-for 併寫法），
  // 原本在 settings-panel 的 12 顆（詳情 10 顆：返回 1、額度讀取器 4、改名／顯示回來／移除 5，換新電腦 2）只是換地方算，門檻 57 不放寬
  const moved = ((deviceDetailSplit + deviceReplaceSplit).match(/<asn-button[\s>]/g) ?? []).length
  assert.equal(moved, 13, '詳情與換新電腦電腦版面共 13 顆共用按鈕（自動換新確認當下，確認鈕放進警示的動作位；同一時間畫面上只有一顆）')
  // 「被擋下的提示」「忘記確認框」搬進 AsnPeerBlocked／AsnForgetConfirm（#1763 C7b-2a）：原本在 settings-panel 的 3 顆（重新認這台 1、確認框取消與確認 2）只是換地方算，門檻 57 不放寬
  const peerBtns = (peerSplit.match(/<asn-button[\s>]/g) ?? []).length
  assert.equal(peerBtns, 3, '被擋下與忘記確認框電腦版面共 3 顆共用按鈕（搬家前後同數）')
  // 「帳號卡」搬進 AsnAccountCard（#2698）：原本在 settings-panel 設備列的 2 顆（切換、重新登入）只是換地方算；#2723 加手機的「取消切換」1 顆，門檻 57 不放寬
  const cardBtns = (accountCard.match(/<asn-button[\s>]/g) ?? []).length
  assert.equal(cardBtns, 5, '帳號卡共 5 顆共用按鈕（切換、重新登入、取消切換，加上 #3521 雲端欄的配對、#3534 配對後的加入夥伴）')
  // 「帳號動作」搬進 AsnAccountAction（#1763 C8b）：原本在 settings-panel 設備列下面的 3 顆（重新登入確認的先不要與確認、進度的關閉）只是換地方算，門檻 57 不放寬
  const actionBtns = (accountActionSplit.match(/<asn-button[\s>]/g) ?? []).length
  assert.equal(actionBtns, 3, '帳號動作電腦版面共 3 顆共用按鈕（先不要、確認、關閉；搬家前後同數）')
  const tabBtns = (deviceAuth.match(/<asn-button[\s>]/g) ?? []).length
  assert.equal(tabBtns, 2, '設備詳情的分頁列共 2 顆共用按鈕（詳情、授權；電腦與手機同一份）')
  const inPanel = (panel.match(/<asn-button[\s>]/g) ?? []).length + updBtns + profBtns + devBtns + moved + peerBtns + cardBtns + actionBtns + tabBtns
  // 下限 57（#2455 二審收緊）：搬完 52＋5＝57 顆；下限留 55 的話從設定頁拿掉 2 顆還是綠。二審建議 56，但 56 只擋得住拿掉 2 顆，
  // 要做到「拿掉 1 顆就紅」得是 57（目前實際顆數）。之後真的有意減按鈕要連這個數字一起改。
  assert.ok(inPanel + aboutBtns >= 58,`原本約 75 顆按鈕都換成共用按鈕（#1860 拿掉設備詳情的帳號區之後剩約 59 顆）；現在 settings-panel ${inPanel} 顆＋「關於」元件 ${aboutBtns} 顆`)
})

test('#2105 設定頁專屬的按鈕尺寸覆寫都刪掉了：樣式表不再替設定頁的按鈕改尺寸／內距／字級', () => {
  for (const sel of ['.launch-set .aero-btn', '.launch-set .sec-head .aero-btn', '.dv-vb .aero-btn', '.dv-tabs .aero-btn', '.launch-cwd-list .aero-btn', '.tm-node .aero-btn', '.tm-act .aero-btn', '.dv-devbtn']) {
    assert.ok(!css.includes(sel), `樣式表不該再有「${sel}」`)
  }
  // 工作管理員改成樹（#1860 F）後舊的 .tm-table 已不存在；守門改掃樹的 .tm-node／.tm-act／.tm-more，並確認真的掃到樹的規則（不是空集合恆真）
  for (const sel of ['.tm-node{', '.tm-act{']) assert.ok(css.includes(sel), `樣式表要有樹的規則「${sel}」，守門才有東西可掃`)
  assert.ok(!css.includes('.tm-table'), '舊表格的樣式不該留著')
  const treeBtnRules = [...css.matchAll(/\.tm-(?:node|act|more|tree)[^{}]*\{[^}]*\}/g)].map(m => m[0]).filter(r => /(?:^|[\s>])\.(?:aero|asn)-btn/.test(r.split('{')[0]))
  for (const r of treeBtnRules) assert.doesNotMatch(r, /(?:font-size|padding|min-height|height|line-height)\s*:/, `樹裡的按鈕不准在樣式表改尺寸／內距／字級：${r}`)
  // 留下的（排版用）規則只准動位置，不准動尺寸、內距、字級
  const kept = ['.launch-set .sec-head>.asn-btn', '.launch-set .set-card>.asn-btn', '.launch-cwd-list .asn-btn', '.dv-tabs .asn-btn']
  for (const sel of kept) {
    const esc = sel.replace(/[.>[\]]/g, '\\$&')
    const rules = [...css.matchAll(new RegExp(`${esc}\\{[^}]*\\}`, 'g'))].map(m => m[0])
    assert.ok(rules.length > 0, `應該留著排版規則：${sel}`)
    for (const r of rules) {
      const body = r.slice(r.indexOf('{'))
      assert.doesNotMatch(body, /font-size|padding|min-height|(?:^|[;{])height|(?:^|[;{])width|line-height/, `${sel} 只准排版，不准改尺寸：${r}`)
      assert.doesNotMatch(body, /(?:margin|gap)[a-z-]*:[^;}]*\d+px/, `${sel} 的間距不寫死 px：${r}`)
    }
  }
})

test('#2105 設備列的切換鈕（第八節）：固定尺寸 fixed、狀態用 current／busy／blocked，一般可切換不加狀態', () => {
  // #2698：設備列搬進共用帳號卡元件（電腦與手機同一份標記），鈕的寫法與條件原樣搬過去（busyNow 改叫元件的 busy 屬性，殼把 busyNow 傳進來）
  const at = accountCard.indexOf('<asn-button fixed class="dv-devbtn"')
  const tag = accountCard.slice(at, accountCard.indexOf('>', at + 40))
  assert.match(tag, /class="dv-devbtn"/)
  assert.match(tag, /:state="b\.look === 'switch' \? '' : b\.look"/)
  assert.match(tag, /:disabled="b\.state !== 'switch' \|\| busy"/, '可不可以按的條件沒有改')
  assert.match(panel, /<asn-account-card[^>]*:busy="busyNow"/, '電腦殼把進行中的旗標傳進元件')
})

// ---------- 實際掛載 ----------
const vend = (key, label, accounts) => ({ key, label, account: '', reported: accounts.length > 0, extra: '', accounts, switchable: false, switchHint: '' })
const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [vend('claude', 'Claude', [{ email: `${key}@b.c`, plan: 'pro', current: true }])], ...o })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', trustOwn: false, autoAdd: true, autoNote: '', mod: '', remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const mountDev = (props, devices) => mountComponent(SettingsPanel, { st: { devices, accounts: ACCT }, meAv: '', catKey: 'devices', ...props })
const OFFLINE = () => [dev('H', '家用機', { self: true }), dev('G', '舊電腦', { online: false, onlineText: '離線', hidden: false })]
const texts = btns => btns.map(b => b.textContent.trim())

test('#2105 永久移除：危險鈕（st-danger）；按下後原位確認，取消在左、確定移除在右，且只有右邊是危險鈕', async () => {
  const m = mountDev({ dev: 'G', devView: 'info' }, OFFLINE())
  try {
    await settle(m)
    const rm = m.findAll('button').find(b => b.textContent.trim() === '永久移除')
    assert.ok(rm, '有永久移除鈕')
    assert.ok(rm.className.includes('st-danger'), '永久移除是危險鈕')
    await m.trigger(rm, 'click'); await settle(m)
    const box = m.container.querySelector('.asn-confirm')
    assert.ok(box, '確認出現在原位（共用的確認元件），不跳框')
    const btns = [...box.querySelectorAll('button')]
    assert.deepEqual(texts(btns), ['取消', '確定移除'], '取消在左、確定在右')
    assert.ok(btns[1].className.includes('st-danger') && !btns[0].className.includes('st-danger'), '只有右邊那顆是危險鈕')
    await m.trigger(btns[0], 'click'); await settle(m)
    assertNoEl(m.container, '.asn-confirm', '取消只收起確認')
    assert.ok(!m.emitted('act').some(e => e[0] === 'device-remove'), '取消不呼叫後端')
  } finally { m.unmount() }
})

test('#2105 永久移除：確定才送 device-remove（確認的右邊那顆）', async () => {
  const m = mountDev({ dev: 'G', devView: 'info', askRemove: true }, OFFLINE())
  try {
    await settle(m)
    const btns = [...m.container.querySelectorAll('.asn-confirm button')]
    assert.deepEqual(texts(btns), ['取消', '確定移除'])
    await m.trigger(btns[1], 'click'); await settle(m)
    assert.deepEqual(m.emitted('act').find(e => e[0] === 'device-remove'), ['device-remove', 'G'])
  } finally { m.unmount() }
})

test('#2105 設備列上方那排頁籤：共用按鈕（次要），按下的那顆標 aria-pressed', async () => {
  const m = mountDev({ dev: 'G', devView: 'info' }, OFFLINE())
  try {
    await settle(m)
    const tabs = [...m.container.querySelectorAll('.dv-tabs button')]
    assert.ok(tabs.length >= 1 && tabs.every(b => b.className.includes('asn-btn') && b.className.includes('lv-secondary')))
    assert.equal(tabs.find(b => b.textContent.trim() === '詳情')?.getAttribute('aria-pressed'), 'true')
  } finally { m.unmount() }
})

const mountWindow = bridge => mountComponent(SettingsPanel, {
  st: { trayOk: true, closeTo: 'tray', autostart: { supported: false }, guard: { supported: false }, bridge: { running: false, legacy: true, takeoverAllowed: true, confirm: true, busy: false, termServerSupported: false, termServerMissing: false, keyProtection: '', error: '', ...bridge } },
  meAv: '', catKey: 'window',
})

test('#2105 改由 ASN 負責的確認：取消在左、確定在右；各自送自己的指令', async () => {
  const m = mountWindow({})
  try {
    await settle(m)
    const btns = [...m.container.querySelectorAll('.asn-confirm button')]
    assert.deepEqual(texts(btns), ['取消', '確定'], '取消在左、確定在右')
    assert.ok(btns[1].className.includes('lv-primary'))
    await m.trigger(btns[0], 'click'); await m.trigger(btns[1], 'click')
    assert.deepEqual(m.emitted('act').map(e => e[0]), ['bridge-takeover-no', 'bridge-takeover-yes'])
  } finally { m.unmount() }
})

test('#2105 改由 ASN 負責的確認：處理中兩顆都不能按（原本的 disabled 條件沒有變）', async () => {
  const m = mountWindow({ busy: true })
  try {
    await settle(m)
    assert.ok([...m.container.querySelectorAll('.asn-confirm button')].every(b => b.disabled))
  } finally { m.unmount() }
})

test('#2105 移除／刪除／結束／忘記／撤銷這類不可復原的動作，按鈕都是危險狀態', () => {
  // 工作管理員的「停止」鈕搬到共用的樹元件（#1860 F），在那個檔裡也要是危險鈕
  const treeTag = [...read('../../ui/lib/tasks/task-tree-view.mjs').matchAll(/<asn-button\b[^>]*>/g)].map(m => m[0]).find(t => t.includes("'tm-ask'"))
  assert.match(treeTag ?? '', /state="danger"/, '停止鈕要是危險鈕')
  // 設備列表的「忘記」鈕搬進 AsnDeviceList（#1763 C7a）：改看元件裡的電腦版面，仍是危險鈕；殼把它接到 forget.ask(r.peer)
  const forgetTag = [...deviceListSplit.matchAll(/<asn-button\b[^>]*>/g)].map(m => m[0]).find(t => t.includes("$emit('forget', r)"))
  assert.match(forgetTag ?? '', /state="danger"/, '設備列表的忘記鈕要是危險鈕')
  // 設備詳情搬進 AsnDeviceDetail（#1763 C7b-1）：「永久移除」「移除額度帳號」鈕改看元件的電腦版面；殼把元件的 remove-ask 接到 askRemove = true
  // 被擋下的「重新認這台」與忘記確認框搬進 AsnPeerBlocked／AsnForgetConfirm（#1763 C7b-2a）：殼把 ask／yes 接回 forget.askReaccept(curKnown)／forget.yes
  const must = ['quota-mm-remove', "$emit('ask')", "$emit('remove-ask')", 'tm-confirm', "$emit('yes')"]
  for (const h of must) {
    const tag = [...`${panel}\n${deviceDetailSplit}\n${peerSplit}`.matchAll(/<asn-button\b[^>]*>/g)].map(m => m[0]).find(t => t.includes(h))
    assert.ok(tag, `找得到按鈕：${h}`)
    assert.match(tag, /state="danger"/, `${h} 要是危險鈕：${tag}`)
  }
  // #2111 ⑥：撤銷代碼收進「⋯」選單，選單項目與原位確認的同意鈕都是危險狀態（見 account-card-2111f.test.mjs）
  assert.equal(accountMenuItems(true).find(i => i.key === 'unshare').danger, true)
  // 反向：取消、一般動作不是危險鈕
  for (const h of ["act('tm-cancel')", "act('pi-setup-remove')", "$emit('rename-cancel')"]) {
    const tag = [...`${panel}\n${deviceDetailSplit}`.matchAll(/<asn-button\b[^>]*>/g)].map(m => m[0]).find(t => t.includes(h))
    assert.ok(tag && !/state="danger"/.test(tag), `${h} 不是危險鈕`)
  }
  // 重新登入的「先不要」搬進 AsnAccountAction（#1763 C8b）：改看元件電腦版面裡發 no 的那顆，仍不是危險鈕；殼把元件的 no 接回 act('relogin-no')
  const noTag = [...accountActionSplit.matchAll(/<asn-button\b[^>]*>/g)].map(m => m[0]).find(t => t.includes("$emit('no')"))
  assert.ok(noTag && !/state="danger"/.test(noTag), "帳號動作的 $emit('no') 不是危險鈕")
  assert.ok(panel.includes(`@no="act('relogin-no')"`), "殼把元件的 no 接回 act('relogin-no')")
})

test('#2105 黃色只給「重新登入」：重新登入鈕是 relogin 狀態，其他按鈕不用', () => {
  // #1860：設備詳情沒有重新登入了，只剩帳號頁設備列那一顆（狀態直接用那一列的 relogin）
  assert.equal((accountCard.match(/class="dv-devbtn dv-relogin-btn"/g) ?? []).length, 1)   // #2698：搬進共用帳號卡元件
  assert.equal((panel.match(/class="dv-devbtn dv-relogin-btn"/g) ?? []).length, 0, '殼裡不再自己畫')
  assert.equal((accountCard.match(/state="relogin"/g) ?? []).length, 0, '不再有寫死 relogin 的第二顆（狀態直接用那一列的 relogin）')
  assert.equal((panel.match(/state="relogin"/g) ?? []).length, 0)
})
