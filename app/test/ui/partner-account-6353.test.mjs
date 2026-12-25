import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { casePage } from '../helpers/partner-page.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'
import { accountPartners } from '../../ui/lib/account/quota-wall.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/partner-account.json', import.meta.url), 'utf8'))
const now = Date.parse('2026-12-24T02:00:00Z')

function pageAccounts(c, devices) {
  const { roster, tree } = casePage(c, devices, now)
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
