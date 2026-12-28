import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import fs from 'node:fs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { PHONE_ACCOUNT_CMDS, invoke, makeAccountsApi, mobileAccountApi } from '../../ui/lib/core/tauri.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { acctRowRun } from '../../ui/lib/mobile/mobile-acct.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { WEB_LOCK_TEXT } from '../../ui/lib/settings/web-lock.mjs'
import { WEB_UNSUPPORTED_CODE } from '../../ui/lib/web/web-errors.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const NODE = 'n_abc123'
const SW_ID = '11111111-1111-4111-8111-111111111111'
const VECTORS = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/acct-switch-body.json', import.meta.url), 'utf8'))
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

function webRig(reply = () => ({ json: {} })) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    calls.push({ action, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    const r = reply(action, calls.length)
    const status = r.status ?? 200
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => r.json ?? {}, text: async () => JSON.stringify(r.json ?? {}) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  setHost(createWebHost({ storage: memory(), backend: createBackend({ base: BASE, session, fetchFn, log: () => {} }), base: BASE, fetchFn }))
  return { calls }
}

const webAccounts = () => createAccountsUi({ invoke, reactive: x => x, api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), switchVendors: ['claude'], remoteRun: acctRowRun(mobileAccountApi), local: capsWeb.hostAgents, rosterOn: capsWeb.accountRoster, sleep: async () => {}, pollMs: 1, log: () => {} })

test('#6864 送給後台的內容和手機相同：跟 Rust 讀同一份向量，格式不對不打後台', async () => {
  const groups = [
    ['list', 'acct_list', c => mobileAccountApi.list(c.node)],
    ['switch', 'acct_switch', c => mobileAccountApi.switchTo(c.node, c.email, c.out?.vendor, c.client_id)],
    ['status', 'acct_switch_status', c => mobileAccountApi.status(c.ids)],
    ['cancel', 'acct_switch_cancel', c => mobileAccountApi.cancel(c.id)],
  ]
  for (const [key, action, run] of groups) {
    for (const c of VECTORS[key]) {
      const r = webRig(() => ({ json: { ok: true } }))
      if (c.out) {
        await run(c)
        assert.deepEqual([r.calls[0].action, r.calls[0].method, r.calls[0].body], [action, 'POST', c.out], JSON.stringify(c))
        assert.equal(r.calls[0].headers['x-asn-user'], 'Bearer header.payload.signature')
      } else {
        await assert.rejects(run(c), e => e.message === c.error, JSON.stringify(c))
        assert.equal(r.calls.length, 0)
      }
    }
  }
  const r = webRig(() => ({ json: { id: SW_ID } }))
  await makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS).remoteRequest(NODE, 'a@b.c', 'claude')
  assert.deepEqual(r.calls[0].body, { node: NODE, vendor: 'claude', email: 'a@b.c' })
  await makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS).remoteRequest(NODE, 'a@b.c', 'grok')
  assert.deepEqual(r.calls[1].body, { node: NODE, vendor: 'grok', email: 'a@b.c' }, '網頁切 Grok 帳號，送出去的是 grok')
})

test('#6864 設備詳情：網頁讀得出選到那台的帳號，切換後顯示結果', async () => {
  const list = { accounts: [{ vendor: 'claude', email: 'a@b.c', plan: 'max', current: false }, { vendor: 'claude', email: 'c@d.e', plan: 'pro', current: true }], reported_at: '2026-12-24T01:00:00Z', asn_online: true }
  let switched = false
  const r = webRig(action => {
    if (action === 'acct_list') return { json: switched ? { ...list, accounts: list.accounts.map(a => ({ ...a, current: a.email === 'a@b.c' })) } : list }
    if (action === 'acct_switch') return { json: { id: SW_ID } }
    if (action === 'acct_switch_status') { switched = true; return { json: { switches: [{ id: SW_ID, node: NODE, email: 'a@b.c', status: 'ok' }] } } }
    return { json: {} }
  })
  const acc = webAccounts()
  await acc.loadReports([NODE])
  assert.deepEqual(acc.state.reports[NODE].accounts.map(a => a.email), ['a@b.c', 'c@d.e'])
  const out = await acc.switchRow({ vendor: 'claude', email: 'a@b.c', node: NODE, label: '家用機', synced: () => acc.state.reports[NODE].accounts.find(a => a.email === 'a@b.c')?.current === true })
  assert.equal(out.phase, 'ok')
  assert.deepEqual(r.calls.map(c => c.action), ['acct_list', 'acct_switch', 'acct_switch_status', 'acct_list'])
})

test('#6864 切換失敗、對方沒同意都講白話', async () => {
  const r = webRig(action => (action === 'acct_switch' ? { status: 403, json: { error: 'forbidden' } } : { json: {} }))
  const acc = webAccounts()
  const out = await acc.switchRow({ vendor: 'claude', email: 'a@b.c', node: NODE, label: '家用機' })
  assert.equal(out.phase, 'fail')
  assert.doesNotMatch(out.text, /HTTP|forbidden|acct_switch/)
  assert.equal(acctErrorText(await mobileAccountApi.switchTo(NODE, 'a@b.c').catch(e => e)), acctErrorText('acct_switch HTTP 403 forbidden'))
  assert.equal(r.calls[0].action, 'acct_switch')
  webRig(action => (action === 'acct_switch' ? { json: { id: SW_ID } } : { json: { switches: [{ id: SW_ID, status: 'denied' }] } }))
  const no = await webAccounts().switchRow({ vendor: 'claude', email: 'a@b.c', node: NODE, label: '家用機' })
  assert.equal(no.phase, 'fail')
  assert.doesNotMatch(no.text, /denied|HTTP/)
})

test('#6864 整個帳號的總清單網頁仍不能讀：不打後台，帳號頁照舊寫說明', async () => {
  const r = webRig()
  assert.equal(capsWeb.accountRoster, false)
  await webAccounts().refreshRoster()
  assert.equal(r.calls.length, 0)
  await assert.rejects(invoke('android_acct_roster'), e => e.message.includes('網頁版還沒有這個功能') || e.code === WEB_UNSUPPORTED_CODE)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /caps\.accountRoster \? ROSTER_TEXT\.noList : WEB_LOCK_TEXT\.accounts/)
  assert.match(WEB_LOCK_TEXT.accounts, /帳號清單/)
})

test('#6864 清單頁在網頁上跟手機一樣用手機那張帳號指令表與可取消的切換', () => {
  const src = read('../../ui/pages/list/use-devices-voice.mjs')
  assert.ok(src.includes('api: accountsApi,'))
  assert.ok(src.includes('remoteRun: accountPhoneApi?.run ?? null,'))
  assert.ok(src.includes('switchVendors: accountPhoneApi?.switchVendors() ?? null,'))
  const web = transportsFor(capsWeb)
  assert.equal(web.accountPhone, DEFAULT_IMPLS.phone.accountPhone)
  for (const name of ['remoteList', 'remoteAsk', 'remoteRequest', 'remoteStatus']) assert.equal(web.accounts[name], DEFAULT_IMPLS.phone.accounts[name], name)
})
