// 夥伴名字上限放寬到 60 的回復檔（20261130810000_partner_name_60_down.sql）：已經有 41～60 字的 new_name 資料時照跑、不失敗。
// 欄位限制用 not valid 加回 40：舊的長名字紀錄留著不檢查，只擋之後新寫入的。
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, read, skip, rows, PC } from './_partner_sync_boot.mjs'

closeAtEnd()

const F60 = '20261130810000_partner_name_60.sql'
const down = read(`../sql/rollback/${F60.replace('.sql', '_down.sql')}`)
const NAME = n => '字'.repeat(n)
const addOp = (db, newName) => db.query(`insert into relay.partner_ops (requested_by, node, name, op, new_name) values ($1, $1, '甲', 'rename', $2)`, [PC, newName])
const check = async db => (await rows(db, `select pg_get_constraintdef(oid) def, convalidated from pg_constraint where conrelid = 'relay.partner_ops'::regclass and conname = 'partner_ops_new_name_check'`))[0]

test('先寫入 50 字的 new_name 再回復：不失敗、那一列留著；之後新寫入超過 40 字被擋、40 字以內照收', { skip }, async () => {
  const db = await boot(f => f <= F60)
  await addOp(db, NAME(50))
  await addOp(db, NAME(60))
  await addOp(db, NAME(5))
  assert.match((await check(db)).def, /<= 60/)

  await db.exec(down)

  assert.deepEqual(await rows(db, `select char_length(new_name)::int n from relay.partner_ops order by 1`), [{ n: 5 }, { n: 50 }, { n: 60 }], '舊的長名字紀錄原樣留著')
  const c = await check(db)
  assert.match(c.def, /<= 40/)
  assert.equal(c.convalidated, false, 'not valid：不回頭檢查舊列')
  await assert.rejects(addOp(db, NAME(41)), /partner_ops_new_name_check/)
  await addOp(db, NAME(40))
  assert.equal((await rows(db, `select count(*)::int c from relay.partner_ops`))[0].c, 4)
})

test('回復之後再套一次放寬：有舊的長名字紀錄也照套，限制回到 60 且是驗證過的', { skip }, async () => {
  const db = await boot(f => f <= F60)
  await addOp(db, NAME(50))
  await db.exec(down)
  await db.exec(read(F60).replace(/create extension if not exists \w+[^;]*;/g, ''))
  const c = await check(db)
  assert.match(c.def, /<= 60/)
  assert.equal(c.convalidated, true)
  await addOp(db, NAME(60))
})
