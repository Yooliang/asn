import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'

const base = tableFor({ state: { signedIn: false } })
const page = await openPage('pages/login/login.html', { state: { signedIn: false }, table: {
  startup_info: { ...base.startup_info, has_node: true, needs_login: true, partners_closed: true },
  auth_status: { signed_in: false, email: null, login_not_saved: false }, auth_locked: false,
} })

test('#9045 登出時關了夥伴：登入畫面講先不收發信、登入後接回來，不說還在收發信', async () => {
  const card = () => page.doc.body.textContent
  await waitFor(() => card().includes('用 Google 登入'), { what: '登入鈕' })
  assert.ok(card().includes('AI 夥伴已經關掉，這台電腦先不收發信。你登入後會接回來。'), card())
  assert.doesNotMatch(card(), /還在收發信|照常工作/)
})
