import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'

const MAILS = ['a@example.com', 'b@example.com'], REPORTED = new Date(Date.now() - 60_000).toISOString()
let using = MAILS[0], status = 'pending'
const now = () => new Date().toISOString()
const report = { asn_online: true, reported_at: REPORTED, accounts: MAILS.map(email => ({ vendor: 'claude', email, plan: 'max', current: email === MAILS[0] })) }
const roster = () => ({ now: now(), accounts: MAILS.map(m => ({ vendor: 'claude', account: m, plan: 'max', windows: [], seen_at: now(), seen_node: 'W', nodes: [{ node: 'W', current: m === using, reported_at: using === MAILS[0] ? REPORTED : now() }] })) })
const base = tableFor({ name: 'live', page: '', state: { signedIn: true } })
const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table: {
  relay_list: { members: [{ id: 'W', name: '公司電腦', platform: 'windows', asn: [{ window_name: 'w', version: '0.4.0', status: 'online' }], agents: [{ name: '阿華', status: 'idle', engine: 'claude', partner_id: 'p_' + 'a'.repeat(20), cwd_label: 'x' }] }] },
  relay_inbox: { messages: [] }, main_visible: true, store_load: storeWithMe(base, deskMe({ tabs: ['@setting'], setting: 'devices' })),
  auth_status: { signed_in: true, email: 'me@example.com' }, cloud_agent_list: { nodes: [] }, claude_accounts_list: [],
  acct_roster: roster(), acct_remote_list: report, acct_remote_request: { id: 's1' }, acct_remote_status: {}, accounts_ledger_read: { error: 'no_snapshot' }, accounts_ledger_save: { ok: true },
} })
const answers = { acct_roster: roster, acct_remote_list: () => report, acct_remote_status: () => ({ switches: [{ id: 's1', status }] }) }
globalThis.__smokeAround.push(async (cmd, args, next) => (answers[cmd] ? answers[cmd]() : next(cmd, args)))
const later = globalThis.setTimeout
globalThis.setTimeout = (fn, ms, ...a) => later(fn, ms === 3000 ? 0 : ms, ...a)
const { openPanel } = await import('../../ui/pages/list/chat-open.mjs')
const row = mail => [...page.doc.querySelectorAll('[data-acct-card]')].find(c => c.dataset.acctCard.endsWith(mail))?.querySelector('.asn-acct-devrow')
const inUse = () => MAILS.filter(m => row(m)?.querySelector('.dv-devbtn')?.textContent.trim() === '使用中')

test('#8714 換帳號等過頭後那台真的換好了：清單一對上，「還在等那台回應」就收掉，只有新的那張寫「使用中」', async () => {
  await openPanel('setting', 'accounts')
  await waitFor(() => inUse().join() === MAILS[0] && row(MAILS[1])?.querySelector('.dv-devbtn')?.textContent.trim() === '切換', { what: '帳號卡' })
  row(MAILS[1]).querySelector('.dv-devbtn').click()
  await waitFor(() => /還在等那台回應/.test(row(MAILS[1]).textContent), { what: '等到上限' })
  using = MAILS[1]
  status = 'ok'
  await openPanel('setting', 'look')
  await openPanel('setting', 'accounts')
  await waitFor(() => inUse().includes(MAILS[1]), { what: '清單更新' })
  assert.deepEqual(inUse(), [MAILS[1]])
  assert.doesNotMatch(row(MAILS[1]).textContent, /還在等那台回應/)
})
