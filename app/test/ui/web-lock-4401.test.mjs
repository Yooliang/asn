import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { jsSource } from '../helpers/js-module.mjs'

globalThis.crypto ??= webcrypto
const calls = []
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push(cmd)
      if (cmd === 'auth_status') return { signed_in: true, email: 'a@example.com' }
      if (cmd === 'auth_account_info') return { email: 'a@example.com', owner_name: '小明', created: '', node_count: 1, this_node_mine: true }
      if (cmd === 'auth_notice_prefs_get') return { levels: {} }
      if (cmd === 'autostart_get') return false
      return null
    },
  },
}
const { AsnProfilePanel } = await import('../../ui/parts/profile-panel.mjs')
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { WEB_LOCK_TEXT } = await import('../../ui/lib/settings/web-lock.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')
const { NOTICE_API } = await import('../../ui/lib/settings/notice-prefs.mjs')
const DOC = { globals: { Document: class FakeDocument {} }, provide: [[NOTICE_API, authApi]] }
const ST = { status: 'online', avBusy: false, hasUpload: true, avMsg: '', nowPlaying: { on: true } }
const STACK = { layout: 'stack', meAv: 'data:x', status: 'online', name: '小明', nameDraft: '小明', accountText: '已登入', statusValue: 'online', statusOptions: { online: '線上' }, psm: '', hasUpload: true }
const disabled = el => el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('is-disabled')

test('#4401 個人頁（電腦版面）鎖住時：換與移除大頭貼、正在聽的歌都灰掉，各寫一句白話', () => {
  const m = mountComponent(AsnProfilePanel, { layout: 'split', hasUpload: true, locked: true })
  try {
    for (const b of m.findAll('.av-set .av-btns button')) assert.ok(disabled(b), b.textContent)
    assert.ok(disabled(m.find('.np-set [role="switch"]')))
    assert.ok(m.container.textContent.includes(WEB_LOCK_TEXT.avatar))
    assert.ok(m.container.textContent.includes(WEB_LOCK_TEXT.nowPlaying))
    assert.ok(!m.container.textContent.includes('目前用的是'))
  } finally { m.unmount() }
})

test('#4401 個人頁（電腦版面）沒鎖時照舊：按鈕可按、說明照舊', () => {
  const m = mountComponent(AsnProfilePanel, { layout: 'split', hasUpload: true })
  try {
    assert.equal(disabled(m.findByText('選擇圖片…')), false)
    assert.equal(disabled(m.findByText('移除，改回自動產生')), false)
    assert.equal(disabled(m.find('.np-set [role="switch"]')), false)
    assert.ok(!m.container.textContent.includes('網頁'))
  } finally { m.unmount() }
})

test('#4401 個人頁（手機版面）鎖住時：換大頭貼、名字、個人訊息都灰掉，狀態照樣能選', () => {
  const m = mountComponent(AsnProfilePanel, { ...STACK, locked: true }, DOC)
  try {
    assert.ok(disabled(m.find('.m-av-big')))
    assert.ok(disabled(m.find('.m-link')))
    assert.ok(disabled(m.find('input[maxlength="40"]')))
    assert.ok(disabled(m.find('input[maxlength="60"]')))
    assert.equal(disabled(m.find('.m-form select')), false)
    for (const t of [WEB_LOCK_TEXT.avatar, WEB_LOCK_TEXT.name, WEB_LOCK_TEXT.psm]) assert.ok(m.container.textContent.includes(t), t)
  } finally { m.unmount() }
  const open = mountComponent(AsnProfilePanel, STACK, DOC)
  try {
    for (const sel of ['.m-av-big', 'input[maxlength="40"]', 'input[maxlength="60"]']) assert.equal(disabled(open.find(sel)), false, sel)
    assert.ok(!open.container.textContent.includes('網頁'))
  } finally { open.unmount() }
})

test('#4401 設定頁「個人」：網頁鎖住就不讀帳號資料、不顯示改名字的欄，寫白話；沒鎖照舊讀', async () => {
  calls.length = 0
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', webLock: true }, DOC)
  try {
    await waitFor(() => m.container.textContent.includes(WEB_LOCK_TEXT.name), { what: '改名字的白話說明' })
    assert.equal(calls.includes('auth_account_info'), false)
    assertNoEl(m, '.login-name')
    for (const b of m.findAll('.av-set .av-btns button')) assert.ok(disabled(b))
    assert.ok(disabled(m.find('.np-set [role="switch"]')))
  } finally { m.unmount() }
  calls.length = 0
  const open = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x' }, DOC)
  try {
    await waitFor(() => open.find('.login-name'), { what: '改名字的欄' })
    assert.ok(calls.includes('auth_account_info'))
    assert.equal(disabled(open.findByText('選擇圖片…')), false)
  } finally { open.unmount() }
})

test('#4401 設定頁「個人」窄版（stack 加 profileApi）：網頁鎖住就不讀帳號資料、名字與個人訊息灰掉、換大頭貼灰掉；沒鎖照舊', async () => {
  calls.length = 0
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', layout: 'stack', webLock: true, profileApi: authApi }, DOC)
  try {
    await waitFor(() => m.container.textContent.includes(WEB_LOCK_TEXT.name), { what: '改名字的白話說明' })
    await waitFor(() => calls.includes('auth_status'), { what: '讀到登入狀態' })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(calls.includes('auth_account_info'), false)
    assert.ok(disabled(m.find('input[maxlength="40"]')))
    assert.ok(disabled(m.find('input[maxlength="60"]')))
    assert.ok(disabled(m.find('.m-av-big')))
  } finally { m.unmount() }
  calls.length = 0
  const open = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', layout: 'stack', webLock: false, profileApi: authApi }, DOC)
  try {
    await waitFor(() => calls.includes('auth_account_info'), { what: '照舊讀帳號資料' })
    assert.equal(disabled(open.find('input[maxlength="40"]')), false)
    assert.equal(disabled(open.find('.m-av-big')), false)
  } finally { open.unmount() }
})

test('#4401 設定頁「通知設定」：網頁鎖住就不讀通知種類、只寫一句白話；沒鎖照舊讀', async () => {
  calls.length = 0
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'notices', webLock: true }, DOC)
  try {
    await waitFor(() => m.container.textContent.includes(WEB_LOCK_TEXT.notice), { what: '通知設定的白話說明' })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(calls.includes('auth_notice_prefs_get'), false)
    assertNoEl(m, '[role="radiogroup"]')
  } finally { m.unmount() }
  calls.length = 0
  const open = mountComponent(SettingsPanel, { st: ST, catKey: 'notices' }, DOC)
  try {
    await waitFor(() => calls.includes('auth_notice_prefs_get'), { what: '照舊讀通知種類' })
    assert.ok(!open.container.textContent.includes(WEB_LOCK_TEXT.notice))
  } finally { open.unmount() }
})

test('#4401 設定頁接線：鎖住的旗標預設看是不是網頁，並交給個人頁、登入區塊、通知設定三處', () => {
  const panel = jsSource('ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /webLock: \{ type: Boolean, default: isWeb \}/)
  assert.match(panel, /:now-playing="st\.nowPlaying\?\.on === true" :locked="webLock"/)
  assert.match(panel, /<narrow-profile v-if="catKey === 'me'[^>]* :locked="webLock"/)
  assert.match(jsSource('ui/lib/roster/narrow-profile.mjs'), /locked: \{ type: Boolean, default: isWeb \}/)
  assert.match(panel, /<login-panel :locked="webLock"><\/login-panel>/)
  assert.match(panel, /<notice-prefs-panel v-if="cat === 'notices'" :layout="panelLayout" :locked="webLock">/)
  assert.match(jsSource('ui/lib/account/login-panel.mjs'), /locked: \{ type: Boolean, default: isWeb \}/)
  assert.match(jsSource('ui/lib/settings/notice-panel.mjs'), /locked: \{ type: Boolean, default: isWeb \}/)
})
