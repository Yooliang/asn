import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { LOGIN_URL_EVENT, createLoginUrl } from '../../ui/lib/account/login-url.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const make = copy => { const hub = createEventHub(); return { hub, m: createLoginUrl({ reactive: x => x, hub, copy }) } }

test('打不開瀏覽器：收到登入網址才有得複製，複製的就是那一個；收掉後不留', async () => {
  const out = []
  const { hub, m } = make(async t => { out.push(t) })
  assert.deepEqual(m.st, { url: '', note: '' })
  hub.emit(LOGIN_URL_EVENT, 'https://x.example/auth?state=1')
  assert.equal(m.st.url, 'https://x.example/auth?state=1')
  await m.press()
  assert.deepEqual([out, m.st.note], [['https://x.example/auth?state=1'], '已複製'])
  m.clear()
  assert.deepEqual(m.st, { url: '', note: '' })
  m.off()
  hub.emit(LOGIN_URL_EVENT, 'https://y.example')
  assert.equal(m.st.url, '')
})

test('複製不了：說一聲，網址還在，可以再按', async () => {
  const { hub, m } = make(async () => { throw new Error('denied') })
  hub.emit(LOGIN_URL_EVENT, 'https://x.example')
  await m.press()
  assert.match(m.st.note, /再按一次/)
  assert.equal(m.st.url, 'https://x.example')
})

test('接線：打不開時繼續等、把網址送給畫面；登入頁和設定頁都接，每次登入前後都收掉', () => {
  assert.match(read('src-tauri/src/accounts/account.rs'), /open_in_browser\(&handle, u\)\.or_else\(\|_\| handle\.emit\("auth-login-url", u\)/)
  const js = read('ui/pages/login/login.js')
  assert.match(js, /dropUrl\(\)\s+try { clearRosterCache\(\); await authApi\.login\(key\); dropUrl\(\) } catch \(e\) { dropUrl\(\);/)
  assert.match(read('ui/pages/login/login.html'), /v-if="manual\.url" @click="copyUrl">{{ t\('login\.copy_url'\) }}/)
  const panel = read('ui/lib/account/login-panel.mjs')
  assert.match(panel, /v-if="manual\.url" @click="copyUrl">{{ t\('login\.copy_url'\) }}/)
  assert.match(panel, /finally { busy\.value = false; waiting\.value = false; dropUrl\(\) }/)
  assert.match(panel, /onUnmounted\(off\)/)
})
