import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { bindNext, isArrived } from '../../ui/lib/account/login.mjs'

const KEPT = '這台設備是別的帳號在用，請用原本的帳號登入。', RESTART = '已經綁定好了，但 ASN 沒能自動重新開啟，請自己關閉後再重新開啟。'
const base = tableFor({ state: { signedIn: true } })
const page = await openPage('pages/login/login.html', { state: { signedIn: true }, table: {
  startup_info: { ...base.startup_info, has_node: true, needs_login: true },
  auth_status: { signed_in: true, email: 'yi@example.com', login_not_saved: false }, auth_locked: false, auth_logout: null,
  auth_bind: { by: 'any', values: {}, fallback: { __fail: KEPT } },
} })
const card = () => page.doc.querySelector('.login-card')
const shows = text => () => card().textContent.includes(text)
const buttons = () => [...card().querySelectorAll('button')].map(b => b.textContent.trim())
const press = label => [...card().querySelectorAll('button')].find(b => b.textContent.includes(label)).click()

test('#9046 換人登入：不再問要不要刪，換好就重開；換不成留在登入畫面，可以再試或換帳號', async () => {
  await waitFor(shows(KEPT), { what: '這台的資料夾沒分開時，說清楚用哪個帳號' })
  assert.deepEqual(buttons(), ['再試一次', '用別的帳號登入'])
  localStorage.setItem('asnRosterCache', '甲的名單')
  localStorage.setItem('asnSkin', '甲的外觀')
  page.answer({ auth_bind: { state: 'other_account', note: '這個節點已經被別的帳號認領了' } })
  press('再試一次')
  await waitFor(shows('這個節點已經被別的帳號認領了'), { what: '沒換成也不進名單' })
  assert.deepEqual([localStorage.getItem('asnRosterCache'), buttons()], ['甲的名單', ['再試一次', '用別的帳號登入']])
  page.answer({ auth_bind: { state: 'created', note: '', restart_failed: RESTART } })
  press('再試一次')
  await waitFor(shows(RESTART), { what: '換好了，重開不了就請他自己開' })
  assert.doesNotMatch(card().textContent, /刪/)
})

test('#9046 重開後第一次進來：先清掉上一位留在瀏覽器裡的，再進名單；本人平常進來不清', async () => {
  const js = fs.readFileSync(new URL('../../ui/pages/login/login.js', import.meta.url), 'utf8')
  assert.match(js, /const out = await authApi\.bind\(\)\s+if \(isArrived\(out\)\) forgetAccountLocals\(\)\s+go\(out\)/)
  assert.deepEqual(['arrived', 'bound', 'created', undefined].map(state => isArrived({ state })), [true, false, false, false])
  assert.deepEqual(bindNext({ state: 'arrived' }), { action: 'enter' })
})
