import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OTHER_ACCOUNT_AUTO_LABEL } from '../../ui/lib/settings/other-account-auto.mjs'
import { WEB_LOCK_TEXT } from '../../ui/lib/settings/web-lock.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const BASE = 'https://relay.example.test'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const server = { settings: {}, bodies: [] }

let host = null
globalThis.__TAURI__ = { core: { invoke: async (cmd, args) => (cmd === 'auth_status' ? { signed_in: true, email: 'a@example.com' } : host.invoke(cmd, args)) } }
const { createBackend } = await import('../../ui/lib/web/web-backend.mjs')
const { createWebHost } = await import('../../ui/lib/web/web-host.mjs')
const { createWebSession } = await import('../../ui/lib/web/web-session.mjs')

const webHost = () => {
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    if (action === 'account_settings') server.bodies.push(init.body)
    const json = action === 'account_settings' ? server.settings : {}
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  return createWebHost({ storage: memory(), backend: createBackend({ base: BASE, session, fetchFn, log: () => {} }), base: BASE, fetchFn, releases: async () => [] })
}
host = webHost()
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { authApi } = await import('../../ui/lib/core/tauri.mjs')

const page = (catKey, { web, phone = false }) => mountComponent(SettingsPanel, { st: { devices: [], accounts: { list: [] }, voice: { cfg: {} } }, catKey, meAv: '', phone, webLock: web, caps: web ? capsWeb : phone ? null : capsDesktop, profileApi: authApi })
const autoSwitch = m => m.find(`[role="switch"][aria-label="${OTHER_ACCOUNT_AUTO_LABEL}"]`)
const claudePage = async settings => {
  Object.assign(server, { settings, bodies: [] })
  const m = page('advanced:claude', { web: true })
  await waitFor(() => server.bodies.length > 0 && autoSwitch(m), { what: '讀到帳號設定' })
  await new Promise(r => setTimeout(r, 5)); await m.nextTick()
  return m
}

test('#7132 網頁版「關於」沒有「檢視記錄」；電腦照舊有，手機照舊沒有', () => {
  for (const [how, has] of [[{ web: true }, false], [{ web: false }, true], [{ web: false, phone: true }, false]]) {
    const m = page('about', how)
    try {
      if (has) assert.ok(m.find('section[aria-label="記錄"]') !== null)
      else assertNoEl(m, 'section[aria-label="記錄"]')
    } finally { m.unmount() }
  }
})

test('#7132 網頁版「換帳號後自動選繼續」照帳號的值顯示、按不動、寫去哪裡改', async () => {
  for (const on of [true, false]) {
    const m = await claudePage({ ai_wake_limit: 20, other_account_auto: on })
    try {
      assert.deepEqual(server.bodies, ['{}'])
      assert.equal(autoSwitch(m).getAttribute('aria-checked'), String(on))
      assert.equal(autoSwitch(m).disabled, true)
      assert.ok(m.container.textContent.includes(WEB_LOCK_TEXT.readOnly))
      assertNoEl(m, '.asn-status.k-fail')
    } finally { m.unmount() }
  }
})

test('#7132 網頁版讀不到這個設定時說原因，不拿預設值頂替', async () => {
  const m = await claudePage({ ai_wake_limit: 20 })
  try {
    assert.match(m.find('.asn-status.k-fail').textContent, /讀不到/)
    assert.equal(autoSwitch(m).disabled, true)
  } finally { m.unmount() }
})

test('#7132 電腦版的開關照舊按得動', async () => {
  const invoke = globalThis.__TAURI__.core.invoke
  globalThis.__TAURI__.core.invoke = async (cmd, args) => (cmd === 'auth_other_account_auto_get' ? true : invoke(cmd, args))
  const m = page('advanced:claude', { web: false })
  try {
    await waitFor(() => autoSwitch(m)?.getAttribute('aria-checked') === 'true', { what: '電腦版讀到值' })
    assert.equal(autoSwitch(m).disabled, false)
    assert.ok(!m.container.textContent.includes(WEB_LOCK_TEXT.readOnly))
  } finally { m.unmount(); globalThis.__TAURI__.core.invoke = invoke }
})
