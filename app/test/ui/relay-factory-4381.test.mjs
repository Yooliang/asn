import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mailTransport, makeRelayApi, relayApi } from '../../ui/lib/core/tauri.mjs'
import { DEFAULT_IMPLS, TRANSPORT_METHODS } from '../../ui/shells/transports.mjs'

const tauriSrc = fs.readFileSync(new URL('../../ui/lib/core/tauri.mjs', import.meta.url), 'utf8')

test('#4381 收寄信的方法只有一份：電腦、手機、網頁拿到的是同一組函式', () => {
  assert.deepEqual(Object.keys(makeRelayApi(async () => null)).sort(), [...TRANSPORT_METHODS.relay].sort())
  for (const m of TRANSPORT_METHODS.relay) {
    assert.equal(mailTransport[m], relayApi[m], `電腦的 ${m} 不是工廠那一份`)
    assert.equal(DEFAULT_IMPLS.desktop.relay[m], relayApi[m], `電腦傳輸的 ${m}`)
    assert.equal(DEFAULT_IMPLS.phone.relay[m], relayApi[m], `手機傳輸的 ${m}`)
    assert.equal(DEFAULT_IMPLS.web.relay[m], relayApi[m], `網頁傳輸的 ${m}`)
  }
})

test('#4381 守門：收信那些指令在 tauri.mjs 只寫一次', () => {
  for (const cmd of ['relay_list', 'relay_inbox', 'relay_ack', 'relay_send', 'relay_chat_history', 'relay_sent_status', 'relay_read_sync', 'relay_avatar', 'relay_partner_avatar', 'relay_set_avatar', 'relay_send_attachment', 'relay_pair']) {
    assert.equal(tauriSrc.split(`('${cmd}'`).length - 1, 1, `${cmd} 寫了不只一次`)
  }
  assert.doesNotMatch(tauriSrc, /makeMobileRelayApi|mobileRelayApi/)
})

test('#4381 守門：畫面與 core 不直接 import relayApi／makeRelayApi，一律經 transportsFor', () => {
  const ui = new URL('../../ui/', import.meta.url)
  const hits = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = new URL(e.name + (e.isDirectory() ? '/' : ''), dir)
      if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p); continue }
      if (!/\.(m?js|html)$/.test(e.name)) continue
      const rel = p.pathname.slice(ui.pathname.length)
      if (rel === 'shells/transports.mjs' || rel === 'lib/core/tauri.mjs') continue
      if (/import\s*\{[^}]*\b(?:relayApi|makeRelayApi)\b[^}]*\}\s*from/.test(fs.readFileSync(p, 'utf8'))) hits.push(rel)
    }
  }
  walk(ui)
  assert.deepEqual(hits, [])
})
