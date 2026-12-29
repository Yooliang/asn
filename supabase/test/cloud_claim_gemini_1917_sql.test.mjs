import { U1, boot, files, one as call, read, skip } from './_partner_sync_boot.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const F = '20261228805000_cloud_claim_gemini.sql'
const mig = read(F)
const down = fs.readFileSync(new URL('../rollback/20261228805000_cloud_claim_gemini_down.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#1917 靜態：只放寬廠牌清單，不動權限、不刪資料，版本號沒撞', () => {
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m); assert.doesNotMatch(f, /delete |truncate |drop table|grant |revoke /i) }
  assert.equal(files.filter(f => f.startsWith('20261228805000_')).length, 1)
})

const start = (db, n, vendor, account) =>
  call(db, 'public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5, p_kind => $4, p_label => $5, p_claim_vendor => $6, p_claim_account => $7)',
    ['ip' + n, 'dev' + n, 'usr' + n, 'cloud', '小雙', vendor, account])
const approve = (db, n, vendor, account) =>
  call(db, 'public.asn_device_code_approve(p_user => $1, p_user_hash => $2, p_node_id => null, p_name => null, p_bell_topic => $3, p_vendor => $4, p_account => $5)',
    [U1, 'usr' + n, 'bell' + n, vendor, account])
const defs = async db => (await db.query("select proname, pg_get_functiondef(oid) d from pg_proc where proname in ('asn_device_code_start', 'asn_device_code_approve') order by proname")).rows

test('#1917 實跑：套用前 gemini 被擋；套用後自報、核准、綁定都收；重套不變；回復後退回四家且函式和原本一字不差', { skip }, async () => {
  const db = await boot(f => f < F)
  const before = await defs(db)
  assert.equal((await start(db, 1, 'gemini', 'me@example.test')).error, 'bad_request')
  await db.exec(mig)
  assert.equal((await start(db, 2, 'gemini', 'me@example.test')).error, undefined)
  const a = await approve(db, 2, 'gemini', 'me@example.test')
  assert.equal(a.bind_vendor, 'gemini')
  assert.equal(a.bind_account, 'me@example.test')
  assert.deepEqual(await approve(db, 2, 'gemini', 'me@example.test'), a, '再按一次接回同一筆')
  assert.equal((await start(db, 3, 'minimax', 'me@example.test')).error, 'bad_request', '沒開放的廠牌照舊不收')
  const after = await defs(db)
  await db.exec(mig)
  assert.deepEqual(await defs(db), after)
  await db.exec(down)
  assert.deepEqual(await defs(db), before)
  assert.deepEqual((await db.query("select claim_vendor, claim_account, bind_vendor, bind_account from relay.device_codes where user_hash = 'usr2'")).rows[0], { claim_vendor: null, claim_account: null, bind_vendor: null, bind_account: null })
  await start(db, 4, 'muse', 'me@example.test')
  assert.equal((await approve(db, 4, 'muse', 'me@example.test')).bind_vendor, 'muse')
})

