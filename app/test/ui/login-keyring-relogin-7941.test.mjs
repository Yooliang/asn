import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'

const base = tableFor({ state: { signedIn: true } })
const page = await openPage('pages/login/login.html', { state: { signedIn: true }, table: {
  startup_info: { ...base.startup_info, has_node: true, needs_login: false },
  auth_status: { signed_in: true, email: 'me@example.com', login_not_saved: true },
  auth_locked: false, auth_bind: { state: 'bound', restart_failed: null },
} })

test('真的登入頁：從名單按「重新登入」進來的，停在這裡給人登入，不會自己跳回名單', async () => {
  const google = await waitFor(() => [...page.doc.querySelectorAll('button')].find(b => b.textContent.trim() === '用 Google 登入'), { what: '登入鈕' })
  await new Promise(r => setTimeout(r, 100))
  assert.equal(google.disabled, false)
  assert.ok(!globalThis.__smokeCalls.some(c => c[0] === 'auth_bind'))
  assert.match(page.win.location.href, /login\.html$/)
})
