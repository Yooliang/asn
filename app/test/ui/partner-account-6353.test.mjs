import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pageAccounts } from '../../../supabase/test/_partner_account_page.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/partner-account.json', import.meta.url), 'utf8'))
const now = Date.parse('2026-12-24T02:00:00Z')

test('#6353 夥伴用哪個帳號：帳號頁抽屜照共用案例逐筆答對', () => {
  assert.ok(V.cases.length >= 20)
  for (const c of V.cases) assert.deepEqual(pageAccounts(c, V.devices, now), c.expect, c.name)
})

test('#6353 只有「那台現在算不算數」兩邊看的東西不同：帳號頁看設備在不在線', () => {
  assert.equal(V.gates.length, 2)
  for (const c of V.gates) assert.deepEqual(pageAccounts(c, V.devices, now), c.page, c.name)
})

test('#6353 後台測試吃同一份案例', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/test/quota_rule_align_sql.test.mjs', import.meta.url), 'utf8')
  for (const f of ['partner-account.json', 'quota-state.json']) assert.ok(sql.includes(`shared/test-vectors/${f}`), f)
})
