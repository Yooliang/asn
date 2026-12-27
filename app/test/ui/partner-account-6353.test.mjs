import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NO_NODE, reportAt, rosterJson } from '../../../supabase/test/_partner_account_cases.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'
import { accountPartners } from '../../ui/lib/account/quota-wall.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/partner-account.json', import.meta.url), 'utf8'))
const now = Date.parse('2026-12-24T02:00:00Z')

function pageAccounts(c, devices) {
  const roster = rosterJson(c, now)
  const online = n => c.device?.[n]?.online !== false
  const friends = c.partners.map(p => ({
    id: p.id, nick: p.id, node: p.node, engine: p.engine ?? '', status: online(p.node) ? 'online' : 'offline',
    usage: usageOf({ compact: 0, ...(typeof p.custom === 'boolean' ? { custom_config: p.custom } : {}) }),
  }))
  const reports = Object.fromEntries(devices.map(n => [n, {
    asnOnline: online(n), reportedAt: reportAt(c, n, now),
    accounts: c.accounts.filter(a => !NO_NODE.includes(a.vendor)).flatMap(a => (a.on ?? []).filter(o => o.node === n).map(o => ({ vendor: a.vendor, email: a.account, plan: '', current: o.current }))),
  }]))
  const tree = withDeviceBuddies(buildDeviceTree({ friends, selfNode: 'Z', roster, reports, now }), { friends, selfNode: 'Z' })
  const vendors = rosterView(roster, { now }).vendors
  const out = Object.fromEntries(c.partners.map(p => [p.id, null]))
  for (const v of vendors) for (const a of v.accounts) for (const p of accountPartners(vendors, { vendor: v.key, account: a.account }, tree)) {
    out[p.id] = out[p.id] === null ? a.account : `${out[p.id]}＋${a.account}`
  }
  return out
}

test('#6353 夥伴用哪個帳號：帳號頁抽屜照共用案例逐筆答對', () => {
  assert.ok(V.cases.length >= 20)
  for (const c of V.cases) assert.deepEqual(pageAccounts(c, V.devices), c.expect, c.name)
})

test('#6353 只有「那台現在算不算數」兩邊看的東西不同：帳號頁看設備在不在線', () => {
  assert.equal(V.gates.length, 2)
  for (const c of V.gates) assert.deepEqual(pageAccounts(c, V.devices), c.page, c.name)
})

test('#6353 後台測試吃同一份案例', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/test/quota_rule_align_sql.test.mjs', import.meta.url), 'utf8')
  for (const f of ['partner-account.json', 'quota-state.json']) assert.ok(sql.includes(`shared/test-vectors/${f}`), f)
})
