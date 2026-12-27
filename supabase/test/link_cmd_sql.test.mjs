import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { migrationFiles, readMigration, runnable, SUPABASE_STUBS } from '../tools/schema-lib.mjs'
import { pushCommand } from '../functions/_shared/link_push.ts'

closeAtEnd()
const MIG = '20261224350000_link_cmd.sql'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const uuid = n => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`
const [U1, U2, T1, T2] = [1, 2, 4, 5].map(uuid)

const NODES = {
  pc: [T1, U1, 'null', 'windows', 'active'], phone: [T1, U1, "'phone'", 'android', 'active'], headless: [T1, U1, "'headless'", 'linux', 'active'],
  web: [T1, U1, "'web'", 'web', 'active'], cloud: [T1, U1, "'cloud'", 'linux', 'active'], gone: [T1, U1, 'null', 'windows', 'revoked'],
  other: [T2, U2, 'null', 'windows', 'active'],
}
const WORLD = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
  insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
  ${Object.entries(NODES).map(([id, [t, u, kind, platform, status]]) => `insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_via)
    values ('${id}', '${id}', '${id}:1', 'bell-${id}', 'member', '${t}', '${u}', '${status}', 'm', '${platform}', ${kind}, ${id === 'web' ? "'web-login'" : 'null'});`).join('\n')}`
const FLAG = (t, v) => `update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"link_push": ${v}}'::jsonb where id = '${t}'`

async function freshDb() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
  await db.exec(WORLD)
  return db
}

const targetOf = async (db, topic) => (await db.query('select public.asn_relay_link_cmd_target($1) r', [topic])).rows[0].r

test('#6222 #6223 #6224 資料庫：只認有本機動作的節點（電腦、手機、無畫面），網頁、雲端、停用的、旗標沒開的帳號都不給；不寫任何表', { skip }, async () => {
  const db = await freshDb()
  for (const node of Object.keys(NODES)) assert.equal(await targetOf(db, `bell-${node}`), null, `旗標沒開 ${node}`)
  await db.exec(FLAG(T1, '"true"'))
  assert.equal(await targetOf(db, 'bell-pc'), null, '旗標要是布林')
  await db.exec(FLAG(T1, 'true'))
  for (const [node, want] of Object.entries({ pc: T1, phone: T1, headless: T1, web: null, cloud: null, gone: null, other: null })) {
    assert.deepEqual(await targetOf(db, `bell-${node}`), want && { node, tenant: want }, node)
  }
  assert.equal(await targetOf(db, 'bell-nobody'), null)
  const { rows } = await db.query('select (select count(*) from relay.link_seq)::int seq, (select count(*) from relay.link_log)::int log')
  assert.deepEqual(rows, [{ seq: 0, log: 0 }], '指令不配號、不留紀錄')
  for (const role of ['anon', 'authenticated']) {
    const { rows: [{ ok }] } = await db.query(`select has_function_privilege('${role}', 'public.asn_relay_link_cmd_target(text)', 'execute') ok`)
    assert.equal(ok, false, role)
  }
  await db.exec(runnable(fs.readFileSync(new URL(`../rollback/${MIG.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')))
  await assert.rejects(targetOf(db, 'bell-pc'), /asn_relay_link_cmd_target/)
  await db.exec(runnable(readMigration(MIG)))
  assert.deepEqual(await targetOf(db, 'bell-pc'), { node: 'pc', tenant: T1 })
})

test('#6956 用設備代號找要問的那一台：跟指令下行同一個條件，網頁、雲端、停用的、旗標沒開的都不給；前端叫不到，回復檔拿得掉', { skip }, async () => {
  const db = await freshDb()
  const nodeOf = async id => (await db.query('select public.asn_relay_link_cmd_node($1) r', [id])).rows[0].r
  assert.equal(await nodeOf('pc'), null, '旗標沒開')
  await db.exec(FLAG(T1, 'true'))
  for (const [node, want] of Object.entries({ pc: T1, phone: T1, headless: T1, web: null, cloud: null, gone: null, other: null, nobody: null })) {
    assert.deepEqual(await nodeOf(node), want && { node, tenant: want }, node)
  }
  for (const role of ['anon', 'authenticated']) {
    const { rows: [{ ok }] } = await db.query(`select has_function_privilege('${role}', 'public.asn_relay_link_cmd_node(text)', 'execute') ok`)
    assert.equal(ok, false, role)
  }
  await db.exec(runnable(fs.readFileSync(new URL('../rollback/20261224440000_link_cmd_node_down.sql', import.meta.url), 'utf8')))
  await assert.rejects(nodeOf('pc'), /asn_relay_link_cmd_node/)
})

test('#6222 #6223 #6224 資料庫查不到、出錯：不推、不丟錯，記錄只有固定字樣', async () => {
  const lines = []
  const saved = console.warn
  console.warn = (...a) => lines.push(a.map(String).join(' '))
  const link = { env: () => 'x'.repeat(40), now: Date.now, fetch: async () => assert.fail('不該推') }
  try {
    await pushCommand({ rpc: async () => ({ data: null, error: null }), link }, 'bell-x', 'perm_req')
    await pushCommand({ rpc: async () => ({ data: null, error: { message: '秘密' } }), link }, 'bell-x', 'perm_req')
    await pushCommand({ rpc: async () => { throw new Error('秘密') }, link }, 'bell-x', 'perm_req')
  } finally { console.warn = saved }
  assert.deepEqual(lines, ['link_push target_failed', 'link_push cmd_failed'])
})
