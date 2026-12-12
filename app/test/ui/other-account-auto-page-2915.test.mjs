// #2915：「換帳號後自動選繼續」是 Claude 的事，不放在「個人」頁。#2923 起放在「進階設定 → Claude」，也不在帳號頁。
// 電腦掛真的 SettingsPanel（指令走假的 __TAURI__）；手機拿 m.html 裡真的那一行標籤掛起來。帳號清單讀不到時開關照樣要在。
// tauri.mjs 在載入時就把 __TAURI__ 抓起來，所以要先放假的、再動態載入設定頁；node --test 每支測試檔各自一個行程。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
// 只有這支沒有任何匯入的字串檔可以先靜態匯入；其他會牽到指令層的一律放在假後端之後再載
import { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } from '../../ui/lib/settings/other-account-auto.mjs'

const calls = []
const server = { signedIn: true, value: true, statusFail: '' }
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'auth_status') { if (server.statusFail) throw new Error(server.statusFail); return { signed_in: server.signedIn, email: 'a@example.com' } }
      if (cmd === 'auth_account_info') return { email: 'a@example.com', owner_name: '小明', created: '', node_count: 1, this_node_mine: true }
      if (cmd === 'auth_other_account_auto_get') return server.value
      if (cmd === 'auth_other_account_auto_set') return args.on
      if (cmd === 'auth_ai_wake_limit_get') return 20
      return null
    },
  },
}
const { ROSTER_TEXT } = await import('../../ui/lib/account/account-roster.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { AsnProfilePanel } = await import('../../ui/parts/profile-panel.mjs')
const { AsnOtherAccountAuto } = await import('../../ui/parts/other-account-auto.mjs')

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const HTML = read('ui/pages/m/m.html'), MJS = read('ui/pages/m/m.js')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const ACCT = { list: [], current: null, busy: false, msg: '', allowSwitch: true }
// 帳號清單讀不到：沒有 myAccounts、也沒有額度讀取器
const mountDesk = catKey => mountComponent(SettingsPanel, { st: { devices: [], accounts: ACCT, myAccounts: null, avBusy: false, voice: { cfg: {} } }, catKey, meAv: '' })
const reset = (over = {}) => { calls.length = 0; Object.assign(server, { signedIn: true, value: true, statusFail: '' }, over) }
const boxOf = m => m.find(`button[role="switch"][aria-label="${OTHER_ACCOUNT_AUTO_LABEL}"]`)
const isOn = b => b.getAttribute('aria-checked') === 'true'
// 斷言只拿字串與布林比，不要把畫面節點交給 assert：斷言失敗時 Node 會展開整棵假 DOM 組訊息，記憶體吃到幾十 GB
const has = (m, sel) => m.find(sel) !== null

test('#2915／#2923 電腦 Claude 頁：帳號清單讀不到時開關照樣在，值照後台打勾；按了存進後台', async () => {
  reset()
  const m = mountDesk('advanced:claude')
  try {
    await settle(m)
    const box = boxOf(m)
    assert.ok(box !== null, '開關在進階設定的 Claude 頁')
    assert.equal(isOn(box), true)
    assert.equal(box.disabled, false)
    assert.ok(m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE), '說明字照舊')
    await m.trigger(box, 'click'); await settle(m)
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_set'), [['auth_other_account_auto_set', { on: false }]])
    assert.equal(isOn(boxOf(m)), false)
  } finally { m.unmount() }
})

test('#2915 電腦「個人」頁完全沒有這個開關，也不再去讀它', async () => {
  reset()
  const m = mountDesk('me')
  try {
    await settle(m)
    assert.equal(has(m, '.login-set'), true, '前提：走到個人頁')
    assert.equal(boxOf(m) !== null, false, '個人頁沒有這個開關')
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_LABEL))
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE))
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { m.unmount() }
})

test('#2923 電腦帳號頁已經沒有這個開關，也不再去讀它（清單照舊）', async () => {
  reset()
  const m = mountDesk('accounts')
  try {
    await settle(m)
    assert.equal(m.find('.dv-none').textContent, ROSTER_TEXT.noList, '前提：走到帳號頁')
    assert.equal(boxOf(m) !== null, false, '帳號頁沒有這個開關')
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_NOTE))
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { m.unmount() }
})

test('#2915 電腦 Claude 頁：沒登入不顯示；問不到登入狀態時仍顯示、變灰並寫原因', async () => {
  reset({ signedIn: false })
  const out = mountDesk('advanced:claude')
  try {
    await settle(out)
    assert.equal(boxOf(out) !== null, false, '沒登入不顯示')
    assert.deepEqual(calls.filter(c => c[0] === 'auth_other_account_auto_get'), [])
  } finally { out.unmount() }
  reset({ statusFail: '暫時連不上' })
  const bad = mountDesk('advanced:claude')
  try {
    await settle(bad)
    const box = boxOf(bad)
    assert.ok(box !== null, '不能整塊無聲消失')
    assert.equal(box.disabled, true)
    assert.equal(isOn(box), false)
    assert.ok(bad.container.textContent.includes('暫時連不上'), '寫出原因')
  } finally { bad.unmount() }
})

// ---- 手機：m.html 裡真的那一行標籤 ----
const TAG = /<asn-other-account-auto [^>]*><\/asn-other-account-auto>/.exec(HTML)?.[0] ?? ''
const mountPhone = ({ signedIn = true, on = true, msg = '' } = {}) => {
  const pressed = []
  const Host = {
    components: { AsnOtherAccountAuto },
    setup: () => ({ acct: { signed_in: signedIn }, autoOn: on, autoBusy: false, autoMsg: msg, toggleAuto: el => pressed.push(el) }),
    template: `<div>${TAG}</div>`,
  }
  return { pressed, m: mountComponent(Host) }
}

test('#2915 手機：開關照後台打開、存不成寫原因，按了把翻過去的值交給殼', async () => {
  assert.ok(TAG, '前提：m.html 有這一行標籤')
  const { m, pressed } = mountPhone({ msg: '這項設定沒有存成，請稍後再試' })
  try {
    await settle(m)
    const box = m.find('.m-card.m-form button[role="switch"]')
    assert.ok(box !== null)
    assert.equal(isOn(box), true)
    assert.equal(box.textContent.trim(), OTHER_ACCOUNT_AUTO_LABEL)
    assert.equal(has(m, 'input[type="checkbox"]'), false)
    assert.equal(m.find('small.m-fine').textContent, OTHER_ACCOUNT_AUTO_NOTE)
    assert.equal(m.find('p.asn-status.k-fail').textContent, '這項設定沒有存成，請稍後再試')
    await m.trigger(box, 'click')
    assert.deepEqual(pressed, [{ checked: false }], '交給殼的是翻過去的值，殼照舊讀 checked')
  } finally { m.unmount() }
})

test('#2915 手機：沒登入時不顯示；讀不到值時變灰不打勾', async () => {
  const out = mountPhone({ signedIn: false }).m
  try { await settle(out); assert.equal(has(out, 'button[role="switch"]'), false) } finally { out.unmount() }
  const { m } = mountPhone({ on: null })
  try {
    await settle(m)
    assert.equal(m.find('button[role="switch"]').disabled, true)
    assert.equal(isOn(m.find('button[role="switch"]')), false)
  } finally { m.unmount() }
})

test('#2915／#2923 手機接線：開關在設定內頁的進階設定裡，帳號與個人頁沒有；元件有註冊、值接共用的狀態', () => {
  const acctPage = HTML.slice(HTML.indexOf("fourthPage.kind === 'acct'"), HTML.indexOf("fourthPage.kind === 'setting'"))
  assert.ok(acctPage.length > 0 && !acctPage.includes('<asn-other-account-auto'), '不在帳號內頁')
  const advanced = HTML.slice(HTML.indexOf('<asn-advanced-settings'), HTML.indexOf('</asn-advanced-settings>'))
  assert.ok(advanced.includes(TAG), '在進階設定裡')
  assert.equal(HTML.split('<asn-other-account-auto').length, 2, '整頁只有一個')
  const profileTag = /<asn-profile-panel [^\n]*<\/asn-profile-panel>/.exec(HTML)[0]
  assert.ok(!/auto-on|toggle-auto/.test(profileTag), '個人頁不再收這個開關的值')
  assert.match(MJS, /app\.component\('AsnOtherAccountAuto', AsnOtherAccountAuto\)/)
  assert.match(MJS, /autoOn: autoContinue\.on, autoBusy: autoContinue\.busy, autoMsg: autoContinue\.msg, toggleAuto: autoContinue\.toggle/)
})

test('#2915 手機「個人」頁（共用元件 stack 版面）沒有這個開關', () => {
  const m = mountComponent(AsnProfilePanel, { layout: 'stack', signedIn: true, meAv: 'data:x' })
  try {
    assert.ok(!m.container.textContent.includes(OTHER_ACCOUNT_AUTO_LABEL))
    assert.equal(has(m, '.asn-switch'), false)
  } finally { m.unmount() }
})
