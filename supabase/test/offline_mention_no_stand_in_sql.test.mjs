import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { handleNodeRoomAction } from '../functions/_shared/rooms.ts'
import { signedRpc } from '../functions/_shared/groups.ts'

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PID = { 甲1: 'p_' + '1'.repeat(20), 甲2: 'p_' + '2'.repeat(20), 甲3: 'p_' + '3'.repeat(20), 乙1: 'p_' + '4'.repeat(20) }
const MEMBER = { 甲1: 'wrk1~甲1', 甲2: 'wrk1~甲2', 甲3: 'wrk1~甲3', 乙1: 'wrk2~乙1' }
const keyOf = n => MEMBER[n]
const hostOf = n => MEMBER[n].split('~')[0]
const hash = s => createHash('sha256').update(s).digest('hex')

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of migrationFiles()) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(online) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('wrk1', '甲電腦', 'k1', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '電腦'),
      ('phn1', '甲手機', 'k2', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('wrk2', '乙電腦', 'k3', 'bell-w2', 'member', '${T2}', '${U2}', 'active', '電腦'),
      ('phn2', '乙手機', 'k4', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機');`)
  for (const n of Object.keys(PID)) {
    await db.query('insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)', [PID[n], hostOf(n) === 'wrk1' ? T1 : T2, hostOf(n), n])
    await db.query("insert into relay.roster(node, name, status, partner_id, seen_at) values ($1, $2, 'idle', $3, now())", [hostOf(n), n, PID[n]])
  }
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    const val = k => args[k] !== null && typeof args[k] === 'object' && !Array.isArray(args[k]) ? JSON.stringify(args[k]) : fn === 'asn_relay_room_wake_set' && k === 'p_info' ? JSON.stringify(args[k]) : args[k]
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(val))).rows[0].r
  }
  const rpc = async (fn, args) => {
    try { return { data: await call(fn, args), error: null } } catch (error) { return { data: null, error } }
  }
  const { id: room } = await call('asn_relay_group_create', { p_user: U1, p_node: 'wrk1', p_name: '小組', p_ai: ['甲1', '甲2', '甲3'].map(keyOf) })
  await call('asn_relay_group_invite_create', { p_user: U1, p_node: 'wrk1', p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('c') })
  assert.equal((await call('asn_relay_group_invite_accept', { p_user: U2, p_node: 'phn2', p_code_hash: hash('c') })).room_id, room)
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [room, keyOf('乙1')])
  let up = []
  const setOnline = names => {
    up = names
    return db.query("update relay.roster set seen_at = case when name = any($1) then now() else now() - interval '1 hour' end", [names])
  }
  await setOnline(online)
  const act = async (node, user, action, params) => {
    const r = await handleNodeRoomAction({ rpc: user ? signedRpc(rpc, user) : rpc, ring: async () => {}, rosterHas: async () => true }, { id: node }, action, { room, ...params })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body
  }
  const readBy = async (n, seq) => (await act(hostOf(n), null, 'room_read', { as_agent: n, since: seq - 1 })).messages.find(m => m.seq === seq)
  const woken = async seq => {
    const out = []
    for (const n of up) if ((await readBy(n, seq)).for_me) out.push(n)
    return out
  }
  const say = async (user, body, extra = {}) => (await act(user === U1 ? 'phn1' : 'phn2', user, 'room_post', { body, ...extra })).seq
  const setCards = (n, user, ask, exec = 0) => db.query(`insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)
    on conflict (ai_partner, user_id) do update set ask_cards = excluded.ask_cards, exec_cards = excluded.exec_cards`, [PID[n], user, hostOf(n), ask, exec])
  const pay = async (n, seq) => handleNodeRoomAction({ rpc, ring: async () => {}, rosterHas: async () => true }, { id: hostOf(n) }, 'room_card_use', { room, partner_id: PID[n], seq, kind: 'ask' })
  return { db, room, act, say, woken, setCards, pay, setOnline }
}

const count = async (w, sql) => (await w.db.query(`select count(*)::int n from ${sql}`)).rows[0].n
const mentions = async (w, seq) => (await w.db.query('select mentions from relay.room_messages where room_id = $1 and seq = $2', [w.room, seq])).rows[0].mentions

test('#8197 點名的夥伴離線：不改叫自己在線的另一位，也不改叫別人的；他上線後自己讀到、叫得醒', { skip }, async () => {
  const w = await world(['甲2', '甲3', '乙1'])
  const seq = await w.say(U1, '@甲1 看一下')
  assert.deepEqual(await w.woken(seq), [])
  assert.deepEqual(await mentions(w, seq), [keyOf('甲1')])
  await w.setOnline(['甲1', '甲2'])
  assert.deepEqual(await w.woken(seq), ['甲1'])
})

test('#8197 受邀的人點名離線的夥伴：在線的都不叫，也沒有用掉對他們的張數', { skip }, async () => {
  const w = await world(['甲2', '乙1'])
  await w.setCards('甲2', U2, 1)
  for (const body of ['@甲1 看一下', '@甲1 再看一下']) {
    const seq = await w.say(U2, body)
    assert.deepEqual(await w.woken(seq), [])
    assert.deepEqual(await mentions(w, seq), [keyOf('甲1')])
  }
  assert.deepEqual(await w.woken(await w.say(U2, '@甲2 直接點')), ['甲2'])
})

test('#8197 點名兩位、一位離線：只叫在線的那一位，不補第三位', { skip }, async () => {
  const w = await world(['甲2', '甲3'])
  assert.deepEqual(await w.woken(await w.say(U1, '@甲1 @甲3 看一下')), ['甲3'])
})

test('#8197 點別人的夥伴都看張數，群組的主人也一樣；沒張數就不叫，也不換成自己的', { skip }, async () => {
  const w = await world(['甲2', '乙1'])
  await w.setCards('乙1', U1, 1)
  const seq = await w.say(U1, '@乙1 看一下')
  assert.deepEqual(await w.woken(seq), ['乙1'])
  assert.equal((await w.pay('乙1', seq)).body.remaining, 0)
  assert.deepEqual(await w.woken(await w.say(U1, '@乙1 再看一下')), [])
  const own = await w.say(U1, '@甲2 看一下')
  assert.deepEqual(await w.woken(own), ['甲2'])
  assert.deepEqual((await w.pay('甲2', own)).body, { free: true })
})

test('#8197 夥伴點名別人的夥伴：沒有張數紀錄也叫得醒，不建紀錄、不扣張數；對方離線時一樣不改叫', { skip }, async () => {
  const w = await world(['甲2', '乙1'])
  const aiSay = async body => (await w.act('wrk1', null, 'room_post', { as_agent: '甲2', body })).seq
  assert.deepEqual(await w.woken(await aiSay('@乙1 交給你')), ['乙1'])
  assert.equal(await count(w, 'relay.ai_cards'), 0)
  assert.equal(await count(w, 'relay.room_card_log'), 0)
  assert.deepEqual(await w.woken(await aiSay('@甲1 交給你')), [])
})
