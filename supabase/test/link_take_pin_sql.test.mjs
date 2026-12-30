import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { migrationFiles, readMigration, runnable, SUPABASE_STUBS } from '../tools/schema-lib.mjs'
import { pushDownlink } from '../functions/_shared/link_push.ts'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../functions/_shared/link_internal.ts'

closeAtEnd()
const MIG = '20261227200000_link_take_pin.sql'
const DOWN = `../rollback/${MIG.replace('.sql', '_down.sql')}`
const PREV = '20261226640000_tenant_inactive_links.sql'
const TAKE = 'public.asn_relay_link_take'
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const [U1, T1] = [1, 4].map(uuid)
const ROOM = 'groom0000001'
const PIN = 'a'.repeat(64)
const NEW_PIN = 'b'.repeat(64)

let dump = null
async function freshDb() {
  if (!dump) {
    const db = new PGlite()
    try {
      await db.exec(SUPABASE_STUBS)
      for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
      dump = await db.dumpDataDir('none')
    } finally { await db.close() }
  }
  return track(new PGlite({ loadDataDir: dump }))
}

const WORLD = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y');
  insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '阿明', '{"link_push": true}');
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
    ('pc1', '阿明的機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows');
  insert into relay.rooms(id, tenant_id, name, created_by) values ('${ROOM}', '${T1}', '專案', 'pc1');
  insert into relay.room_members(room_id, member) values ('${ROOM}', '~u:${U1}');`

async function world() {
  const db = await freshDb()
  await db.exec(WORLD)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    try {
      const { rows } = await db.query(`select to_jsonb(public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) r`, keys.map(k => args[k]))
      return { data: rows[0].r, error: null }
    } catch (error) { return { data: null, error } }
  }
  const ok = async (fn, args) => {
    const { data, error } = await rpc(fn, args)
    assert.equal(error, null, String(error))
    return data
  }
  const login = async () => {
    const session = crypto.randomUUID()
    const { node } = await ok('asn_relay_web_touch', { p_user: U1, p_session: session, p_device_hash: crypto.randomBytes(32).toString('hex'), p_label: 'Chrome（Windows）', p_create: true, p_pin: true })
    return { session, node: node.id, topic: node.bell_topic }
  }
  const pin = (w, op, hash = null) => ok('asn_relay_web_pin', { p_user: U1, p_session: w.session, p_op: op, p_hash: hash })
  const push = async (topic, ref, on) => {
    const pushed = []
    const vars = { [LINK_INTERNAL_SECRET_ENV]: 'link-take-pin-'.padEnd(40, 'p'), [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal', ...(on ? { ASN_WEB_PIN: '1' } : {}) }
    const fetch = async (_url, init) => {
      pushed.push(await new Response(init.body).json())
      return Response.json({ ok: true, delivered: 1 })
    }
    const room = { rpc, ring: async () => {}, rosterHas: async () => true }
    await pushDownlink({ room, link: { env: k => vars[k], now: Date.now, fetch } }, topic, ref)
    return pushed.flatMap(p => p.nodes).sort()
  }
  const mail = async (node, topic, on = true) => {
    const id = crypto.randomUUID()
    await db.query(`insert into relay.messages(id, tenant_id, from_node, from_agent, to_node, body) values ($1, $3, 'pc1', '小甲', $2, '一封信')`, [id, node, T1])
    return push(topic, { mail: id }, on)
  }
  const say = async (topics, on = true) => {
    const { rows } = await db.query('update relay.rooms set last_seq = last_seq + 1 where id = $1 returning last_seq::int seq', [ROOM])
    const { seq } = rows[0]
    await db.query(`insert into relay.room_messages(room_id, seq, from_member, from_kind, trust, body) values ($1, $2, $3, 'human', 'owner', '一句話')`, [ROOM, seq, `~u:${U1}`])
    return push(topics[0], { room: ROOM, seq, topics }, on)
  }
  const both = async (w, on) => [await mail(w.node, w.topic, on), await say([w.topic], on)]
  return { db, rpc, ok, login, pin, mail, say, both }
}

const pick = sql => {
  const at = sql.indexOf(`create or replace function ${TAKE}(`)
  assert.ok(at >= 0)
  return sql.slice(at, sql.indexOf('$function$;', sql.indexOf('as $function$', at) + 13) + '$function$;'.length)
}

test('靜態：只動往下送那一支、不開放給前端；新版只多一個參數與一個判斷；回復檔逐字還原上一版', () => {
  const [mig, down] = [readMigration(MIG), readMigration(DOWN)]
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;\n[\s\S]*\ncommit;\n$/)
    assert.doesNotMatch(sql, /grant [^;]*to (anon|authenticated|public)|alter table|create table/i)
    assert.deepEqual([...sql.matchAll(/create or replace function (\S+)\(/g)].map(m => m[1]), [TAKE])
  }
  const before = pick(readMigration(PREV))
  assert.equal(pick(down), before)
  const changed = pick(mig).split('\n').filter(l => !before.split('\n').includes(l))
  assert.equal(changed.length, 3, changed.join('\n'))
})

test('網頁的 PIN 打開時，往下送照畫面狀態；別的網頁與電腦不受影響', { skip }, async () => {
  const w = await world()
  const a = await w.login()
  const b = await w.login()
  const two = [a.node, b.node].sort()
  assert.deepEqual(await w.both(a), [[], []], '還沒建立 PIN')
  await w.pin(a, 'set', PIN)
  await w.pin(b, 'open', PIN)
  assert.deepEqual([await w.both(a), await w.say([a.topic, b.topic])], [[[a.node], [a.node]], two])
  await w.pin(a, 'lock')
  assert.deepEqual([await w.both(a), await w.say([a.topic, b.topic]), await w.mail('pc1', 'bell-pc1')], [[[], []], [b.node], ['pc1']], '鎖住')
  await w.pin(a, 'open', PIN)
  assert.deepEqual([await w.both(a), await w.say([a.topic, b.topic])], [[[a.node], [a.node]], two], '解鎖後')
  await w.ok('asn_relay_device_web_pin_set', { p_user: U1, p_actor: 'pc1', p_hash: NEW_PIN })
  assert.deepEqual([await w.both(a), await w.both(b)], [[[], []], [[], []]], '電腦設了新的 PIN')
})

test('不用 PIN 的帳號照送；PIN 沒打開時跟現在一樣', { skip }, async () => {
  const w = await world()
  const a = await w.login()
  const sent = [[a.node], [a.node]]
  assert.deepEqual(await w.both(a, false), sent)
  await w.pin(a, 'set', PIN)
  await w.pin(a, 'lock')
  assert.deepEqual(await w.both(a, false), sent)
  await w.db.exec(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ('U${'c'.repeat(32)}', '${U1}', 'line@x.y')`)
  assert.deepEqual(await w.both(a), sent, '從 LINE 進來的帳號')
})

test('回復檔實套：回到上一版（不收新參數），再套新版恢復', { skip }, async () => {
  const w = await world()
  const a = await w.login()
  await w.pin(a, 'set', PIN)
  await w.pin(a, 'lock')
  await w.db.exec(runnable(readMigration(DOWN)))
  assert.deepEqual(await w.both(a, false), [[a.node], [a.node]])
  assert.match(String((await w.rpc('asn_relay_link_take', { p_topics: [a.topic], p_pin: true })).error), /does not exist/)
  await w.db.exec(runnable(readMigration(MIG)))
  assert.deepEqual([await w.both(a), await w.both(a, false)], [[[], []], [[a.node], [a.node]]])
})
