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
const { NOW_PLAYING_TEXT } = await import('../../ui/lib/roster/now-playing.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')
const { NOTICE_API } = await import('../../ui/lib/settings/notice-prefs.mjs')
const DOC = { globals: { Document: class FakeDocument {} }, provide: [[NOTICE_API, authApi]] }
const ST = { status: 'online', avBusy: false, hasUpload: true, avMsg: '', nowPlaying: { on: true } }
const STACK = { meAv: 'data:x', status: 'online', name: '小明', nameDraft: '小明', accountText: '已登入', statusValue: 'online', statusOptions: { online: '線上' }, psm: '', hasUpload: true }
const disabled = el => el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('is-disabled')

const switchOf = (m, label) => m.findAll('[role="switch"]').find(b => b.getAttribute('aria-label') === label)

test('#4401 「個人」頁的正在聽的歌：鎖住時開關灰掉、說明改寫白話', async () => {
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', webLock: true, profileApi: authApi }, DOC)
  try {
    await waitFor(() => switchOf(m, NOW_PLAYING_TEXT.label), { what: '個人頁載入完' })
    assert.ok(disabled(switchOf(m, NOW_PLAYING_TEXT.label)))
    await m.trigger(m.find(`.asn-help[aria-label="${NOW_PLAYING_TEXT.label}說明"]`), 'click')
    assert.ok(m.container.textContent.includes(WEB_LOCK_TEXT.nowPlaying))
    assert.ok(!m.container.textContent.includes(NOW_PLAYING_TEXT.note))
  } finally { m.unmount() }
})

test('#5855 「個人」頁按正在聽的歌的開關：設定頁送出 now-playing 指令與新值，不是 notify', async () => {
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', profileApi: authApi }, DOC)
  try {
    await waitFor(() => switchOf(m, NOW_PLAYING_TEXT.label), { what: '個人頁載入完' })
    m.clearEmitted()
    await m.trigger(switchOf(m, NOW_PLAYING_TEXT.label), 'click')
    assert.deepEqual(m.emitted('act'), [['now-playing', false]])
  } finally { m.unmount() }
})

test('#4401 「個人」頁的正在聽的歌：沒鎖時照舊可按、說明照舊', async () => {
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', profileApi: authApi }, DOC)
  try {
    await waitFor(() => switchOf(m, NOW_PLAYING_TEXT.label), { what: '個人頁載入完' })
    assert.equal(disabled(switchOf(m, NOW_PLAYING_TEXT.label)), false)
    await m.trigger(m.find(`.asn-help[aria-label="${NOW_PLAYING_TEXT.label}說明"]`), 'click')
    assert.ok(m.container.textContent.includes(NOW_PLAYING_TEXT.note))
    assert.ok(!m.container.textContent.includes(WEB_LOCK_TEXT.nowPlaying))
  } finally { m.unmount() }
})

test('#4401 個人頁（手機版面）鎖住時：換大頭貼、個人訊息灰掉，名字與狀態照樣能改', () => {
  const m = mountComponent(AsnProfilePanel, { ...STACK, locked: true }, DOC)
  try {
    assert.ok(disabled(m.find('.m-av-big')))
    assert.ok(disabled(m.find('.m-link')))
    assert.equal(disabled(m.find('input[maxlength="40"]')), false, '名字網頁可以改')
    assert.ok(disabled(m.find('input[maxlength="60"]')))
    assert.equal(disabled(m.find('.m-form select')), false)
    for (const t of [WEB_LOCK_TEXT.avatar, WEB_LOCK_TEXT.psm]) assert.ok(m.container.textContent.includes(t), t)
  } finally { m.unmount() }
  const open = mountComponent(AsnProfilePanel, STACK, DOC)
  try {
    for (const sel of ['.m-av-big', 'input[maxlength="40"]', 'input[maxlength="60"]']) assert.equal(disabled(open.find(sel)), false, sel)
    assert.ok(!open.container.textContent.includes('網頁'))
  } finally { open.unmount() }
})

test('#4401 設定頁「個人」：網頁鎖住時名字照樣能讀能改（#5711），頭像與正在聽的歌灰掉；沒鎖照舊讀', async () => {
  calls.length = 0
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', webLock: true, profileApi: authApi }, DOC)
  try {
    await waitFor(() => calls.includes('auth_account_info') && m.find('input[maxlength="40"]'), { what: '讀名字與名字欄' })
    assert.equal(disabled(m.find('input[maxlength="40"]')), false)
    assert.ok(disabled(m.find('.m-av-big')))
  } finally { m.unmount() }
  calls.length = 0
  const open = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', profileApi: authApi }, DOC)
  try {
    await waitFor(() => calls.includes('auth_account_info'), { what: '照舊讀帳號資料' })
    assert.equal(disabled(await waitFor(() => open.find('.m-av-big'), { what: '換大頭貼鈕' })), false)
  } finally { open.unmount() }
})

test('#4401 設定頁「個人」窄版（stack 加 profileApi）：網頁鎖住時名字照樣能讀能改（#5711）、個人訊息與換大頭貼灰掉；沒鎖照舊', async () => {
  calls.length = 0
  const m = mountComponent(SettingsPanel, { st: ST, catKey: 'me', meAv: 'data:x', layout: 'stack', webLock: true, profileApi: authApi }, DOC)
  try {
    await waitFor(() => calls.includes('auth_account_info'), { what: '讀到帳號名字' })
    assert.equal(disabled(m.find('input[maxlength="40"]')), false)
    await new Promise(r => setTimeout(r, 20))
    assert.ok(!m.container.textContent.includes('這台電腦已連到你的帳號'), '網頁只讀得到名字，不顯示電腦連線那一句')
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

test('#4401 設定頁接線：鎖住的旗標預設看是不是網頁，並交給個人頁（含正在聽的歌）、登入區塊、通知設定', () => {
  const panel = jsSource('ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /webLock: \{ type: Boolean, default: isWeb \}/)
  assert.match(panel, /<narrow-profile v-if="catKey === 'me' && profileApi"[^>]* :locked="webLock"/)
  assert.match(panel, /<narrow-profile v-if="catKey === 'me' && profileApi"[^>]* :now-playing-row="!phone"/)
  assert.match(jsSource('ui/lib/roster/narrow-profile.mjs'), /<login-panel v-if="loaded && !acct\.signed_in && !loadErr" :locked="locked"/)
  assert.match(jsSource('ui/lib/roster/narrow-profile.mjs'), /locked: \{ type: Boolean, default: isWeb \}/)
  assert.match(panel, /<notice-prefs-panel v-if="cat === 'notices'" :layout="panelLayout" :locked="webLock">/)
  assert.match(jsSource('ui/lib/account/login-panel.mjs'), /locked: \{ type: Boolean, default: isWeb \}/)
  assert.match(jsSource('ui/lib/settings/notice-panel.mjs'), /locked: \{ type: Boolean, default: isWeb \}/)
})
