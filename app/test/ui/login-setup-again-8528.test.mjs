import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'

const CUT = '連線失敗：連不上 ASN，請檢查網路', RESTART = '請自己重新開啟'
const IN = { signed_in: true, email: 'me@example.com', login_not_saved: false }, OUT = { signed_in: false, email: null, login_not_saved: false }
const base = tableFor({ state: { signedIn: false } })
const page = await openPage('pages/login/login.html', { state: { signedIn: false }, table: {
  startup_info: { ...base.startup_info, has_node: false, needs_login: true },
  auth_status: OUT, auth_locked: false, auth_login: IN, auth_logout: null, auth_bind: { by: 'any', values: {}, fallback: { __fail: CUT } },
} })
const buttons = () => [...page.doc.querySelectorAll('.login-card button')].map(b => b.textContent.trim())
const press = label => [...page.doc.querySelectorAll('.login-card button')].find(b => b.textContent.includes(label)).click()
const shows = text => () => page.doc.querySelector('.login-card').textContent.includes(text)
const asked = (what = /^auth_(login|bind)$/) => globalThis.__smokeCalls.map(c => c[0]).filter(c => what.test(c))

test('#8528 登入好了、設定這台電腦時斷線：留在再試一次，再試只重做設定，不再開瀏覽器登入', async () => {
  await waitFor(shows('用 Google 登入'), { what: '登入鈕' })
  page.answer({ auth_status: IN })
  press('用 Google 登入')
  await waitFor(shows(CUT), { what: '說連不上' })
  assert.ok(shows('已經登入了，只差把這台電腦設定好')())
  press('用別的帳號登入')
  await waitFor(() => asked(/^auth_logout$/).length === 1, { what: '登出，換帳號登入' })
  const seen = asked(/^auth_status$/).length
  press('再試一次'); press('再試一次')
  await waitFor(() => asked(/^auth_status$/).length > seen && shows(CUT)(), { what: '再斷一次還在原地' })
  assert.deepEqual(buttons(), ['再試一次', '用別的帳號登入'])
  page.answer({ auth_bind: { state: 'bound', restart_failed: RESTART } })
  press('再試一次')
  await waitFor(shows(RESTART), { what: '設定好了' })
  assert.deepEqual(asked(), ['auth_login', 'auth_bind', 'auth_bind', 'auth_bind'])
})
