import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { transportsFor } from '../../ui/shells/transports.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

function webRig() {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    calls.push({ action, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    const json = { accounts: [], reported_at: '2026-12-28T00:00:00Z', asked: true }
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  setHost(createWebHost({ storage: memory(), backend: createBackend({ base: BASE, session, fetchFn, log: () => {} }), base: BASE, fetchFn }))
  return { calls, accounts: transportsFor(capsWeb).accounts }
}

test('#8678 網頁版當場問那台電腦的登入狀態，acct_list 要帶 ask:true，回應的 asked 才回得來', async () => {
  const { calls, accounts } = webRig()
  const v = await accounts.remoteAsk('n_abc123')
  const hit = calls.find(c => c.action === 'acct_list')
  assert.ok(hit, '有打 acct_list')
  assert.deepEqual(hit.body, { node: 'n_abc123', ask: true })
  assert.equal(v?.asked, true)
})

test('#8678 一般讀帳號清單照舊只帶 node', async () => {
  const { calls, accounts } = webRig()
  await accounts.remoteList('n_abc123')
  const hit = calls.find(c => c.action === 'acct_list')
  assert.deepEqual(hit.body, { node: 'n_abc123' })
})
