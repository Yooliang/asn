import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'

const CUT = '連線失敗：連不上 ASN，請檢查網路'
const base = tableFor({ state: { signedIn: true } })
const page = await openPage('pages/login/login.html', { state: { signedIn: true }, table: {
  startup_info: { ...base.startup_info, has_node: false, needs_login: true },
  auth_status: { signed_in: true, email: 'me@example.com', login_not_saved: false }, auth_locked: false, auth_bind: { by: 'any', values: {}, fallback: { __fail: CUT } },
} })
const card = () => page.doc.querySelector('.login-card')
const button = text => [...card().querySelectorAll('button')].find(b => b.textContent.includes(text))

test('#8528 打開時已經登入、設定斷線也留在再試一次；登入在這時候失效，就換回登入鈕', async () => {
  const again = await waitFor(() => button('再試一次'), { what: '再試一次' })
  assert.ok(!button('用 Google 登入'))
  page.answer({ auth_status: { signed_in: false, email: null, login_not_saved: false } })
  again.click()
  await waitFor(() => button('用 Google 登入')?.disabled === false, { what: '可以按的登入鈕' })
  assert.ok(card().textContent.includes(CUT))
  assert.ok(!button('再試一次'))
})
