import { closeAtEnd } from './_pglite_close.mjs'
import { boot, files, one, read, rows, skip, PC, PC2, U1 } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261230151000_acct_switch_grok_row.sql'
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

async function ready(include) {
  const db = await boot(include)
  await db.exec(`
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC2}', '筆電', '0.5.0', 'online', now());
    insert into relay.asn_accounts(node, accounts) values ('${PC2}', '${JSON.stringify([
      { vendor: 'grok', email: 'g@x.test', plan: '', current: false },
      { vendor: 'claude', email: 'c@x.test', plan: 'max', current: true },
      { vendor: 'codex', email: 'o@x.test', plan: 'plus', current: false },
    ])}');`)
  return db
}
const ask = (db, vendor, email) => one(db, 'public.asn_relay_acct_switch($1, $2, $3, $4, $5)', [PC, PC2, vendor, email, U1])
const clear = db => db.exec('delete from relay.account_switches')

test('從別台切換 Grok 帳號：存得進去，那台領得到，帶著是哪一家', { skip }, async () => {
  const db = await ready(() => true)
  assert.match((await ask(db, 'grok', 'g@x.test')).id, /^[0-9a-f-]{36}$/)
  const taken = await one(db, 'public.asn_relay_acct_switch_pending($1)', [PC2])
  assert.deepEqual(taken.requests.map(r => [r.vendor, r.email]), [['grok', 'g@x.test']])
  await clear(db)
  assert.ok((await ask(db, 'claude', 'c@x.test')).id)
})

test('別家的信箱、還沒開放切換的廠牌照樣退回，不會存進去', { skip }, async () => {
  const db = await ready(() => true)
  assert.deepEqual(await ask(db, 'grok', 'c@x.test'), { error: 'unknown_account' })
  assert.deepEqual(await ask(db, 'gemini', 'o@x.test'), { error: 'bad_vendor' })
  assert.equal((await rows(db, 'select 1 from relay.account_switches')).length, 0)
})

test('沒有這一支時 Grok 被資料庫擋下；已經有 Grok 指令時也退得回去，重套不壞', { skip }, async () => {
  const before = await ready(f => f < F)
  await assert.rejects(ask(before, 'grok', 'g@x.test'), /account_switches_vendor_check/)
  const db = await ready(f => files.includes(f) && f <= F)
  assert.ok((await ask(db, 'grok', 'g@x.test')).id)
  await db.exec(down)
  assert.equal((await rows(db, 'select vendor from relay.account_switches'))[0].vendor, 'grok')
  await clear(db)
  await assert.rejects(ask(db, 'grok', 'g@x.test'), /account_switches_vendor_check/)
  await db.exec(read(F))
  await db.exec(read(F))
  assert.ok((await ask(db, 'grok', 'g@x.test')).id)
})
