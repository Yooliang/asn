import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LOGOUT_ONLY_LABEL, LOGOUT_PHONE_NOTE, LOGOUT_WEB_NOTE } from '../../ui/lib/account/login.mjs'
import { ACTION_TEXT } from '../../ui/lib/device/device-order.mjs'
import { WEB_LOCK_TEXT } from '../../ui/lib/settings/web-lock.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'

globalThis.__TAURI__ = { core: { invoke: async cmd => (cmd === 'auth_status' ? { signed_in: true, email: 'a@example.com' } : null) } }
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')

const DEVICE = () => withIdentity({ key: 'W', label: '工作機', self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [] })
const WEB = { webLock: true, caps: capsWeb }, DESKTOP = { webLock: false, caps: capsDesktop }, PHONE = { webLock: false, phone: true, caps: capsAndroid, layout: 'stack' }
const st = () => ({ devices: [DEVICE()], accounts: { list: [], current: null, busy: false, msg: '' }, known: { ownFp: '', qr: null, busy: false, peers: [], error: '', renameError: '' }, voice: { cfg: {} }, avSelf: {}, status: 'online' })
const page = (catKey, how, props = {}) => mountComponent(SettingsPanel, { st: st(), catKey, meAv: 'data:x', profileApi: authApi, ...how, ...props })
const button = (m, text) => m.findAll('button').find(b => b.textContent.trim() === text)

test('#7148 網頁版設備詳情：「改名」按不動，寫去哪裡改，寬窄都一樣', async () => {
  for (const layout of ['split', 'stack']) {
    const m = page('devices', WEB, { dev: 'W', layout })
    try {
      const rename = await waitFor(() => button(m, ACTION_TEXT.rename), { what: '改名鈕' })
      assert.equal(rename.disabled, true, layout)
      assert.ok(m.container.textContent.includes(WEB_LOCK_TEXT.rename), layout)
      await m.trigger(rename, 'click')
      assertNoEl(m, 'form input[type="text"]')
    } finally { m.unmount() }
  }
})

test('#7148 電腦版寬、窄照舊能改名', async () => {
  for (const layout of ['split', 'stack']) {
    const m = page('devices', DESKTOP, { dev: 'W', layout })
    try {
      const rename = await waitFor(() => button(m, ACTION_TEXT.rename), { what: '改名鈕' })
      assert.ok(!m.container.textContent.includes(WEB_LOCK_TEXT.rename))
      await m.trigger(rename, 'click')
      await waitFor(() => m.find('form input[type="text"]'), { what: '改名的輸入框' })
    } finally { m.unmount() }
  }
})

test('#7148 登出確認照平台寫：網頁說這個瀏覽器，手機說這支手機，電腦照舊問要不要一起關閉', async () => {
  for (const [how, says] of [[WEB, LOGOUT_WEB_NOTE], [PHONE, LOGOUT_PHONE_NOTE], [DESKTOP, LOGOUT_ONLY_LABEL]]) {
    const m = page('me', how)
    try {
      await m.trigger(await waitFor(() => button(m, '登出'), { what: '登出鈕' }), 'click')
      await waitFor(() => m.container.textContent.includes(says), { what: says })
      if (how === WEB) assert.doesNotMatch(m.container.textContent, /這支手機/)
    } finally { m.unmount() }
  }
})
