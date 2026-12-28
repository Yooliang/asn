import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const HELPER = new URL('../helpers/live-page.mjs', import.meta.url).href

function openLogin(info, status) {
  const code = `
    import { openPage } from ${JSON.stringify(HELPER)}
    const table = {
      startup_info: ${JSON.stringify({ node: 'P', window_name: '測試機', old_names: [], error: null, has_node: true, last_login: null, shot: false, version: '0.0.0', ...info })},
      auth_status: ${JSON.stringify({ signed_in: true, email: 'me@example.com', ...status })},
      auth_bind: { state: 'existing' },
    }
    const page = await openPage('pages/login/login.html', { table })
    for (let i = 0; i < 20; i++) await new Promise(setImmediate)
    const buttons = [...page.doc.querySelectorAll('.login-btn')]
    process.stdout.write(JSON.stringify({ at: page.win.location.pathname, ready: buttons.length > 0 && buttons.every(b => !b.disabled) }))
    process.exit(0)
  `
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000 }))
}

test('#7898 登入沒存下來時，從名單按「重新登入」停在登入畫面，兩顆登入鈕都能按', () => {
  assert.deepEqual(openLogin({ needs_login: false }, { login_not_saved: true }), { at: '/pages/login/login.html', ready: true })
})

test('#7898 還沒進名單、登入已經在的，開到登入畫面自動接著做', () => {
  assert.equal(openLogin({ needs_login: true }).at, '/pages/list/list.html')
})
