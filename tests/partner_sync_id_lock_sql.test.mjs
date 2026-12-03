// #2479 兩台不同節點同時用同一個還沒人用過的編號建夥伴：同步函式在處理任何一列之前，先把整批的編號（去重、按固定順序）各加一把交易鎖，
// 後到的等先到的提交，再往下查就看得到那位夥伴、走 refused，不會撞主鍵。
// pglite 只有一條連線、測不出真的同時進來，所以這裡驗兩件事：①交易還沒結束時，每個合法編號的鎖都握在手上（拿掉加鎖就紅）；
// ②兩台各自帶同一個沒人用過的編號，先到的建、後到的 refused 且不報錯。
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, P, S, PC, PC2, skip, rows, sync, count } from './_partner_sync_boot.mjs'

closeAtEnd()

const win = (name, partnerId, s) => ({ name, engine: 'claude', ...(s ? { session_id: S(s) } : {}), ...(partnerId === undefined ? {} : { partner_id: partnerId }) })
const KEY = `((classid::bigint << 32) | objid::bigint)`

/** 在一個還沒結束的交易裡跑同步，回傳「這個交易握著的 advisory 鎖」的鍵（排序過） */
async function heldKeys(db, windows, node = PC) {
  let held
  await db.transaction(async tx => {
    await tx.query(`select public.asn_relay_partner_sync($1, $2::jsonb) r`, [node, JSON.stringify(windows)])
    held = (await tx.query(`select ${KEY}::text k from pg_locks where locktype = 'advisory' and objsubid = 1 and granted order by 1`)).rows.map(r => r.k)
  })
  return held.sort()
}
const keyOf = async (db, text) => String((await rows(db, `select hashtext($1)::bigint k`, [text]))[0].k)

test('每個合法的夥伴編號（同一個只算一把）都在交易結束前鎖住；加上節點那一把', { skip }, async () => {
  const db = await boot()
  const node = await keyOf(db, `partner_sync:${PC}`)
  const k = async id => keyOf(db, `partner_id:${id}`)
  const held = await heldKeys(db, [win('甲', P(1), 1), win('乙', P(2), 2), win('丙', P(2), 3), win('丁', P(3))])
  assert.deepEqual(held, [node, await k(P(1)), await k(P(2)), await k(P(3))].sort())
})

test('沒帶編號（舊版電腦）、編號格式不對或型別錯：不加編號鎖，只有節點那一把', { skip }, async () => {
  const db = await boot()
  const node = await keyOf(db, `partner_sync:${PC}`)
  assert.deepEqual(await heldKeys(db, [win('甲', undefined, 1), { name: 'H-ASN', engine: 'asn' }]), [node])
  assert.deepEqual(await heldKeys(db, [win('乙', 'p_' + 'A'.repeat(20), 2), win('丙', 7, 3), win('丁', null, 4)]), [node])
})

test('名字不合規則被丟掉的列，它的編號不鎖（那一列不處理）', { skip }, async () => {
  const db = await boot()
  const node = await keyOf(db, `partner_sync:${PC}`)
  assert.deepEqual(await heldKeys(db, [{ name: '', partner_id: P(5) }]), [node])
})

test('交易結束鎖就放掉（下一個交易重新拿）', { skip }, async () => {
  const db = await boot()
  const first = await heldKeys(db, [win('甲', P(1), 1)])
  assert.equal(first.length, 2)
  assert.deepEqual(await rows(db, `select count(*)::int c from pg_locks where locktype = 'advisory'`), [{ c: 0 }])
  assert.deepEqual(await heldKeys(db, [win('甲', P(1), 1)]), first)
})

test('兩台各自帶同一個沒人用過的編號：先到的建，後到的 refused、不報錯；各自帶的別的編號照建', { skip }, async () => {
  const db = await boot()
  const a = await sync(db, [win('甲', P(1), 1), win('乙', P(2), 2)], PC)
  assert.deepEqual(a.partners.map(p => p.partner_id), [P(1), P(2)])
  const b = await sync(db, [win('丙', P(2), 3), win('丁', P(3), 4)], PC2)
  assert.deepEqual(b.refused, [P(2)])
  assert.deepEqual(b.partners.map(p => p.partner_id), [P(3)])
  assert.equal(await count(db), 3)
  assert.deepEqual(await rows(db, `select node from relay.partners where partner_id = $1`, [P(2)]), [{ node: PC }])
})
