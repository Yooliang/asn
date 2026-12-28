import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { handleResume, RESUME_MAIL_LIMIT, RESUME_ROOM_LIMIT } from '../functions/_shared/resume.ts'
import { readNodeInbox } from '../functions/_shared/inbox_exclude.ts'
import { handleNodeRoomAction } from '../functions/_shared/rooms.ts'
import { signedRpc } from '../functions/_shared/groups.ts'

closeAtEnd()
const F = '20261224150000_inbox_resume_cursor.sql'
const PREV = '20261212160000_node_kind_only.sql'
const FN = 'public.asn_relay_inbox'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, head) => {
  const i = sql.indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  const end = 'to service_role;\n'
  return sql.slice(i, sql.indexOf(end, sql.indexOf('$function$;', i)) + end.length)
}
const OLD_HEAD = '(p_node text, p_exclude_agents text[] DEFAULT NULL::text[])'
const NEW_HEAD = '(p_node text, p_exclude_agents text[] DEFAULT NULL::text[], p_after_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)'
const FILTER = '      and (p_after_at is null or (m.created_at, m.id) > (p_after_at, p_after_id))\n'
const OLD_LIMIT = '    order by m.created_at, m.id limit 50\n'
const NEW_LIMIT = '    order by m.created_at, m.id limit least(greatest(coalesce(p_limit, 50), 1), 50)\n'
const OLD_SIG = `${FN}(text, text[])`
const NEW_SIG = `${FN}(text, text[], timestamp with time zone, uuid, integer)`

test('#6215 靜態：收信函式只多游標與上限、其餘與上一版逐字相同；換掉舊簽章、只開給 service_role；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && readMigration(f).includes(`create or replace function ${FN}(`)).at(-1), PREV)
  for (const f of files.filter(f => f > F && readMigration(f).includes(`create or replace function ${FN}(`))) assert.ok(readMigration(f).includes(FN + NEW_HEAD), `${f} 要保留游標與上限`)
  const prev = fnOf(readMigration(PREV), FN)
  const want = prev.replace(OLD_HEAD, NEW_HEAD).replace(OLD_LIMIT, FILTER + NEW_LIMIT).replaceAll(OLD_SIG, NEW_SIG)
  assert.notEqual(want, prev)
  assert.equal(fnOf(mig, FN), want)
  assert.ok(mig.includes(`drop function if exists ${OLD_SIG};`))
  assert.ok(down.includes(`drop function if exists ${NEW_SIG};`))
  assert.equal(fnOf(down, FN), prev)
  assert.ok(mig.includes(`revoke all on function ${NEW_SIG} from public, anon, authenticated;`))
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4'
const PID = 'p_' + '1'.repeat(20)
const AI = `${W1}~p01`

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '小美的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機');
    insert into relay.roster(node, name, engine) values ('${W1}', 'p01', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${W1}', 'p01');`)
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const rpc = async (fn, args) => {
    try { return { data: await call(fn, args), error: null } } catch (e) { return { data: null, error: { message: String(e.message) } } }
  }
  const g1 = (await call('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '專案', p_ai: [AI] })).id
  const g2 = (await call('asn_relay_group_create', { p_user: U2, p_node: Q2, p_name: '別人的群組', p_ai: [] })).id
  assert.ok(g1 && g2)
  const post = async (room, body, as = 'phone') => {
    const who = as === 'phone' ? { p_node: PHN, p_agent: null, p_signed_user: U1 } : as === 'ai' ? { p_node: W1, p_agent: 'p01', p_signed_user: null } : { p_node: Q2, p_agent: null, p_signed_user: U2 }
    const r = await call('asn_relay_room_post', { ...who, p_room: room, p_body: body, p_mentions: [], p_owner: false, p_ask_default: 10, p_exec_default: 3 })
    assert.ok(r.seq, JSON.stringify(r))
    return r.seq
  }
  const send = async body => {
    const r = await call('asn_relay_send', { p_from_node: W1, p_from_agent: 'p01', p_to_node: PHN, p_to_agent: null, p_body: body, p_reply_to: null })
    assert.ok(r.id, JSON.stringify(r))
    return r.id
  }
  const put = (to, body, at, id) => db.query(
    `insert into relay.messages(id, from_node, to_node, body, tenant_id, created_at) values (coalesce($1::uuid, gen_random_uuid()), $2, $2, $3, $4, $5::timestamptz)`,
    [id ?? null, to, body, to === Q2 ? T2 : T1, at])
  const room = (node, signed) => {
    const d = { rpc, ring: async () => {}, rosterHas: async () => true }
    if (signed) d.rpc = signedRpc(rpc, signed)
    return d
  }
  const resume = (node, { signed = null, cursor, agent } = {}) =>
    handleResume({ rpc, room: room(node, signed), signed }, { id: node }, { ...(cursor ? { cursor } : {}), ...(agent ? { as_agent: agent } : {}) })
  const roomRead = (node, r, since, { signed = null, agent } = {}) =>
    handleNodeRoomAction(room(node, signed), { id: node }, 'room_read', { room: r, since, limit: RESUME_ROOM_LIMIT, ...(agent ? { as_agent: agent } : {}) })
  return { db, rpc, g1, g2, post, send, put, resume, roomRead }
}

const bodies = list => list.map(m => m.body)
const roomBodies = (res, id) => (res.body.rooms.find(r => r.room === id)?.messages ?? []).map(m => m.body)
const pullAll = async (w, node, opt = {}) => {
  const mail = []
  const rooms = new Map()
  let cursor = opt.cursor
  let rounds = 0
  for (;;) {
    const r = await w.resume(node, { ...opt, cursor })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    mail.push(...bodies(r.body.mail))
    for (const x of r.body.rooms) rooms.set(x.room, [...(rooms.get(x.room) ?? []), ...x.messages.map(m => m.seq)])
    cursor = r.body.cursor
    rounds++
    if (!r.body.has_more) return { mail, rooms, cursor, rounds }
    assert.ok(rounds < 10, '續拉沒有收斂')
  }
}

const scenarios = {
  '斷線補漏：用舊游標只補到斷線期間的信與群組訊息，順序對、不重複，看不到別人的': async w => {
    await w.send('信一'); await w.send('信二')
    await w.post(w.g1, '早安'); await w.post(w.g1, '收到', 'ai')
    const first = await w.resume(PHN, { signed: U1 })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.deepEqual(bodies(first.body.mail), ['信一', '信二'])
    assert.deepEqual(roomBodies(first, w.g1), ['早安', '收到'])
    assert.equal(first.body.has_more, false)
    for (const b of ['信三', '信四', '信五']) await w.send(b)
    for (const [b, as] of [['午安', 'ai'], ['在嗎', 'phone'], ['在', 'ai']]) await w.post(w.g1, b, as)
    await w.post(w.g2, '別人的群組訊息', 'other')
    await w.put(Q2, '別人的信', new Date().toISOString())
    const again = await w.resume(PHN, { signed: U1, cursor: first.body.cursor })
    assert.equal(again.status, 200, JSON.stringify(again.body))
    assert.deepEqual(bodies(again.body.mail), ['信三', '信四', '信五'])
    assert.deepEqual(roomBodies(again, w.g1), ['午安', '在嗎', '在'])
    assert.deepEqual(again.body.rooms.map(r => r.room), [w.g1])
    const seqs = again.body.rooms[0].messages.map(m => m.seq)
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
    assert.ok(Math.min(...seqs) > first.body.cursor.rooms[w.g1])
    const https = await w.roomRead(PHN, w.g1, first.body.cursor.rooms[w.g1], { signed: U1 })
    assert.deepEqual(https.body.messages.map(m => [m.seq, m.body]), again.body.rooms[0].messages.map(m => [m.seq, m.body]))
    const inbox = await readNodeInbox(w.rpc, PHN, null, { after: first.body.cursor.mail, limit: RESUME_MAIL_LIMIT })
    assert.deepEqual(bodies(inbox.data), bodies(again.body.mail))
    const idle = await w.resume(PHN, { signed: U1, cursor: again.body.cursor })
    assert.deepEqual([idle.body.mail.length, idle.body.rooms.length, idle.body.has_more], [0, 0, false])
  },
  '分批：信與群組訊息超過一批時帶 has_more，續拉到完全部拿到、不重複；同一時間寫入的信從 id 接續': async w => {
    const t0 = Date.parse('2026-12-24T01:00:00Z')
    for (let i = 0; i < RESUME_MAIL_LIMIT + 10; i++) {
      const at = new Date(t0 + (i === RESUME_MAIL_LIMIT ? RESUME_MAIL_LIMIT - 1 : i) * 1000).toISOString()
      await w.put(PHN, `信${String(i).padStart(2, '0')}`, at, i === RESUME_MAIL_LIMIT - 1 ? '00000000-0000-4000-8000-000000000001' : i === RESUME_MAIL_LIMIT ? 'ffffffff-0000-4000-8000-000000000001' : null)
    }
    for (let i = 0; i < RESUME_ROOM_LIMIT + 5; i++) await w.post(w.g1, `第${i}則`, i % 2 ? 'ai' : 'phone')
    const all = await pullAll(w, PHN, { signed: U1 })
    assert.ok(all.rounds >= 2)
    assert.deepEqual(all.mail, Array.from({ length: RESUME_MAIL_LIMIT + 10 }, (_, i) => `信${String(i).padStart(2, '0')}`))
    const seqs = all.rooms.get(w.g1)
    assert.equal(seqs.length, RESUME_ROOM_LIMIT + 5)
    assert.equal(new Set(seqs).size, seqs.length)
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
  },
  '授權：resume 看得到的範圍與 inbox、room_read 一致，別人的信、沒加入的群組兩個入口都讀不到': async w => {
    await w.send('給手機的信')
    await w.put(Q2, '給小美的信', new Date().toISOString())
    await w.post(w.g1, '專案訊息')
    await w.post(w.g2, '小美群組訊息', 'other')
    const asOther = await w.resume(Q2, { signed: U2 })
    assert.deepEqual(bodies(asOther.body.mail), ['給小美的信'])
    assert.deepEqual(asOther.body.rooms.map(r => r.room), [w.g2])
    assert.deepEqual(bodies((await readNodeInbox(w.rpc, Q2, null)).data), ['給小美的信'])
    assert.equal((await w.roomRead(Q2, w.g1, 0, { signed: U2 })).status, 403)
    const peek = await w.resume(Q2, { signed: U2, cursor: { v: 1, rooms: { [w.g1]: 0 } } })
    assert.ok(!peek.body.rooms.some(r => r.room === w.g1))
    assert.ok(!(w.g1 in peek.body.cursor.rooms))
    const unsigned = await w.resume(PHN)
    assert.deepEqual(unsigned.body.rooms, [])
    assert.equal((await w.roomRead(PHN, w.g1, 0)).status, 403)
    const nodeOnly = await w.resume(W1)
    assert.deepEqual([nodeOnly.body.mail, nodeOnly.body.rooms], [[], []])
    assert.equal((await w.roomRead(W1, w.g1, 0)).status, 403)
    const asAi = await w.resume(W1, { agent: 'p01' })
    assert.deepEqual(roomBodies(asAi, w.g1), ['專案訊息'])
    assert.deepEqual((await w.roomRead(W1, w.g1, 0, { agent: 'p01' })).body.messages.map(m => m.body), ['專案訊息'])
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await useThenClose(await world(sql), fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}
const cut = (from, to) => {
  const sql = mig.replace(from, to)
  assert.notEqual(sql, mig, from)
  return sql
}
const [MISS, PAGE, AUTH] = Object.keys(scenarios)

test('#6215 實跑：斷線補漏一次取回、分批續拉、授權與 HTTPS 入口一致', { skip }, async () => {
  await run(mig)
})

test('#6215 還原驗證：沒套本 migration 或套了回復檔，用游標補漏的情境紅', { skip }, async () => {
  await run('', new Set([MISS, PAGE, AUTH]))
  await run(down, new Set([MISS, PAGE, AUTH]))
})

test('#6215 還原驗證：拿掉游標過濾、排序、同一時間的 id 接續、收件節點的限制，各自那條紅', { skip }, async () => {
  await run(cut(FILTER, ''), new Set([MISS, PAGE]))
  await run(cut('order by m.created_at, m.id limit', 'order by m.created_at desc, m.id desc limit'), new Set([PAGE]))
  await run(cut('(m.created_at, m.id) > (p_after_at, p_after_id)', 'm.created_at > p_after_at'), new Set([PAGE]))
  await run(cut('where m.to_node = p_node and m.acked_at is null', 'where m.acked_at is null'), new Set([MISS, AUTH]))
})
