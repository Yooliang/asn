import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NAME = '20261224310000_node_tenant'
const up = read(`../migrations/${NAME}.sql`)
const down = read(`../rollback/${NAME}_down.sql`)
const TENANT = 'aaaaaaaa-0000-4000-8000-000000000001'

test('#6212 查節點屬於哪個帳號的函式：只授權後台、唯讀、在交易內，回復檔拿得掉', () => {
  for (const sql of [up, down]) assert.match(sql, /^begin;\n[\s\S]*\ncommit;\n$/)
  assert.match(up, /\n stable\n security definer\n set search_path to ''\n/)
  assert.match(up, /revoke all on function public\.asn_relay_node_tenant\(text\) from public, anon, authenticated;\ngrant execute on function public\.asn_relay_node_tenant\(text\) to service_role;/)
  assert.doesNotMatch(up, /\b(insert|update|delete|drop|truncate|alter)\b/i)
})

const PGlite = await fastPGlite()
test('#6212 實跑：啟用中與已移除的節點都查得到帳號，不存在的回空；一般角色不能呼叫；回復後函式不在', { skip: PGlite ? false : '沒有安裝 @electric-sql/pglite' }, async () => {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text, tenant_id uuid);
    insert into relay.nodes values ('PC1', 'active', '${TENANT}'), ('CLOUD1', 'left', '${TENANT}'), ('LONE', 'active', null);`)
  await db.exec(up)
  const ask = async (node) => (await db.query('select public.asn_relay_node_tenant($1) as t', [node])).rows[0].t
  assert.deepEqual([await ask('PC1'), await ask('CLOUD1'), await ask('LONE'), await ask('NOPE')], [TENANT, TENANT, null, null])
  await db.exec('set role service_role')
  assert.equal(await ask('PC1'), TENANT)
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(ask('PC1'), /permission denied/)
  }
  await db.exec('reset role')
  await db.exec(down)
  await assert.rejects(ask('PC1'), /does not exist/)
})
closeAtEnd()
