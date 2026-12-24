import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221950000_group_list_left.sql'
const PREV = '20261220180000_group_list_members_quota.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const fnOf = sql => {
  const i = sql.indexOf('create or replace function public.asn_relay_group_list(')
  assert.ok(i >= 0)
  return code(sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length))
}

test('#4399 靜態：群組清單以最後一版為底，只在回傳多接一段已離開的群組；回復檔換回同一份', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(files.filter(f => f < F && /create or replace function\s+public\.asn_relay_group_list\s*\(/i.test(readMigration(f))).at(-1), PREV)
  const before = fnOf(readMigration(PREV)), now = fnOf(mig)
  const a = "  return jsonb_build_object('rooms', relay.rooms_members_with_quota(p_node, v_out));"
  assert.equal(before.split(a).length, 2)
  const [head, tail] = before.split(a)
  assert.ok(now.startsWith(head + "  return jsonb_build_object('rooms', relay.rooms_members_with_quota(p_node, v_out))\n    || case when v_u is null or p_owner then '{}'::jsonb else jsonb_build_object('left_rooms', ("))
  assert.ok(now.endsWith(') x)) end;' + tail))
  assert.equal(fnOf(down), before)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/)
    assert.match(sql, /grant execute on function public\.asn_relay_group_list\(text, boolean, uuid\) to service_role;/)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', WEB = 'webu2a'
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(apply = true) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '主持人'), ('${T2}', '${U2}', 'LINE 會員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now());
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const invite = async (room, c) => {
    await rpc('asn_relay_group_invite_create', { p_user: U1, p_node: PHN, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c), p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null })
    assert.equal((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash(c) })).room_id, room)
  }
  const join = async name => {
    const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: name, p_ai: [`${W1}~p01`] })
    await invite(g.id, name)
    return g.id
  }
  const leave = room => rpc('asn_relay_group_leave', { p_user: U2, p_node: WEB, p_room: room })
  const list = (node = WEB, user = U2) => rpc('asn_relay_group_list', { p_node: node, p_owner: false, p_signed_user: user })
  return { db, rpc, invite, join, leave, list }
}

const scenarios = {
  '退出的群組列在已離開清單，只帶代號、名稱、離開時間': async w => {
    const a = await w.join('案子甲'); const b = await w.join('案子乙')
    await w.leave(a)
    const r = await w.list()
    assert.deepEqual(r.rooms.map(x => x.id), [b])
    assert.deepEqual(r.left_rooms.map(x => [x.id, x.name, Object.keys(x).sort().join()]), [[a, '案子甲', 'id,left_at,name']])
  },
  '重新加入後就不在已離開清單': async w => {
    const a = await w.join('案子甲')
    await w.leave(a)
    await w.invite(a, '再邀一次')
    const r = await w.list()
    assert.deepEqual([r.rooms.map(x => x.id), r.left_rooms], [[a], []])
  },
  '主持人自己沒離開過：清單裡沒有別人的離開紀錄': async w => {
    const a = await w.join('案子甲')
    await w.leave(a)
    assert.deepEqual((await w.list(PHN, U1)).left_rooms, [])
  },
  '沒有本人簽章的讀者（AI 節點）不帶已離開清單': async w => {
    await w.join('案子甲')
    assert.equal('left_rooms' in await w.list(W1, null), false)
  },
}

test('#4399 實跑：群組清單另帶本人已離開的群組', { skip }, async () => {
  for (const [name, fn] of Object.entries(scenarios)) await (await openWorld(() => world()))(fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('#4399 還原驗證：沒套本 migration 時前三條會紅', { skip }, async () => {
  for (const [i, [name, fn]] of Object.entries(scenarios).entries()) {
    const outcome = await (await openWorld(() => world(false)))(fn).then(() => 'green', () => 'red')
    assert.equal(outcome, i < 3 ? 'red' : 'green', name)
  }
})
