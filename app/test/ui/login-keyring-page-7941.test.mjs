import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'

const base = tableFor({ state: { signedIn: true } })
const RESTART = '請自己重新開啟'
const info = { ...base.startup_info, has_node: true, needs_login: true }
const page = await openPage('pages/login/login.html', { state: { signedIn: true }, table: {
  startup_info: info,
  auth_status: { signed_in: false, email: null, login_not_saved: false },
  auth_locked: true, auth_unlock: null, auth_bind: { state: 'bound', restart_failed: RESTART },
} })
const button = name => [...page.doc.querySelectorAll('button')].find(b => b.textContent.trim() === name)
const asked = () => globalThis.__smokeCalls.map(c => c[0])

test('真的登入頁：金鑰庫鎖著時只有解鎖；解鎖後自動接回原本的登入', async () => {
  const unlock = await waitFor(() => button('解鎖'), { what: '解鎖鈕' })
  assert.ok(!button('用 Google 登入') && !asked().includes('auth_status'))
  page.answer({ auth_locked: false, auth_status: { signed_in: true, email: 'me@example.com', login_not_saved: false } })
  unlock.click()
  await waitFor(() => page.doc.body.textContent.includes(RESTART), { what: '接回登入後的畫面' })
  assert.deepEqual(asked().filter(c => c === 'auth_unlock' || c === 'auth_bind'), ['auth_unlock', 'auth_bind'])
})
