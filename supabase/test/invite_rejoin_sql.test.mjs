import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221940000_invite_rejoin.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return code(sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length))
}
const lastDefiner = name => files.filter(f => f < F && new RegExp(`create or replace function\\s+public\\.${name}\\s*\\(`, 'i').test(readMigration(f))).at(-1)
const block = key => `  if i.used_at is not null and i.used_by_user = p_user and i.result_room is not null
     and relay.room_human_member(i.result_room, p_user) is not null then
    return jsonb_build_object('joined', true, 'room_id', i.result_room, 'kind', i.kind, '${key}', (select r.name from relay.rooms r where r.id = i.result_room));
  end if;
`

test('#4399 靜態：看邀請與接受邀請都以最後一版為底，只多「已加入」那一段；回復檔換回同一份', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const [name, prev, key] of [['asn_relay_group_invite_preview', '20261023170200_groups_p1a_actions.sql', 'room_name'], ['asn_relay_group_invite_accept', '20261221920000_invite_perm.sql', 'name']]) {
    assert.equal(lastDefiner(name), prev, name)
    const before = fnOf(readMigration(prev), name)
    const anchor = "    return jsonb_build_object('error', 'invalid_invite');\n  end if;\n"
    assert.equal(before.split(anchor).length, 2, name)
    assert.equal(fnOf(mig, name), before.replace(anchor, anchor + block(key)), name)
    assert.equal(fnOf(down, name), before, name)
  }
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', WEB = 'webu2a', Q3 = 'thr5d6'
const hash = s => createHash('sha256').update(s).digest('hex')

async function boot(apply) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (apply) await db.exec(mig)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', 'LINE 會員'), ('${T3}', '${U3}', '旁人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${Q3}', '旁人的手機', 'k4', 'bell-q3', 'member', '${T3}', '${U3}', 'active', '手機');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');`)
  return db
}
const rpc = async (db, fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}

async function world(apply = true) {
  const db = await boot(apply)
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [] })
  const invite = c => rpc(db, 'asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null,
  })
  const preview = (user, node, c) => rpc(db, 'asn_relay_group_invite_preview', { p_user: user, p_node: node, p_code_hash: hash(c) })
  const accept = (user, node, c) => rpc(db, 'asn_relay_group_invite_accept', { p_user: user, p_node: node, p_code_hash: hash(c) })
  return { db, g, invite, preview, accept }
}

const scenarios = {
  '只有網頁登入節點的帳號：看得到邀請、接受得了': async w => {
    await w.invite('c1')
    assert.equal((await w.preview(U2, WEB, 'c1')).room_name, '案子')
    assert.equal((await w.accept(U2, WEB, 'c1')).room_id, w.g.id)
  },
  '同一個人再點用過的連結：看邀請與接受都回已加入與群組': async w => {
    await w.invite('c1'); await w.accept(U2, WEB, 'c1')
    assert.deepEqual(await w.preview(U2, WEB, 'c1'), { joined: true, room_id: w.g.id, kind: 'room', room_name: '案子' })
    assert.deepEqual(await w.accept(U2, WEB, 'c1'), { joined: true, room_id: w.g.id, kind: 'room', name: '案子' })
    assert.equal((await w.db.query(`select count(*)::int n from relay.room_messages where room_id = $1 and body like '%加入了群組%'`, [w.g.id])).rows[0].n, 1, '不重複寫加入訊息')
  },
  '過期之後再點：已加入的照樣直接進群組': async w => {
    await w.invite('c1'); await w.accept(U2, WEB, 'c1')
    await w.db.query(`update relay.person_invites set expires_at = now() - interval '1 hour'`)
    assert.equal((await w.preview(U2, WEB, 'c1')).joined, true)
  },
  '別人點用過的連結：仍是失效': async w => {
    await w.invite('c1'); await w.accept(U2, WEB, 'c1')
    assert.deepEqual(await w.preview(U3, Q3, 'c1'), { error: 'invite_used' })
    assert.deepEqual(await w.accept(U3, Q3, 'c1'), { error: 'invite_used' })
  },
  '退出群組後再點：仍是失效': async w => {
    await w.invite('c1'); await w.accept(U2, WEB, 'c1')
    await rpc(w.db, 'asn_relay_group_leave', { p_user: U2, p_node: WEB, p_room: w.g.id })
    assert.deepEqual(await w.preview(U2, WEB, 'c1'), { error: 'invite_used' })
    assert.deepEqual(await w.accept(U2, WEB, 'c1'), { error: 'invite_used' })
  },
  '一對一升級的邀請：再點回升級出的群組': async w => {
    await w.db.query(`insert into relay.roster(node, name, engine, seen_at) values ('${PHN}', 'p01', 'claude', now())`)
    await rpc(w.db, 'asn_relay_group_invite_create', {
      p_user: U1, p_node: PHN, p_kind: 'conversation', p_room: null, p_src_node: PHN, p_src_agent: 'p01', p_seed: 0, p_code_hash: hash('c2'),
      p_invitee: 'line', p_perm: null, p_ai_note: null, p_consent_version: null,
    })
    const a = await w.accept(U2, WEB, 'c2')
    assert.ok(a.room_id, JSON.stringify(a))
    assert.deepEqual(await w.preview(U2, WEB, 'c2'), { joined: true, room_id: a.room_id, kind: 'conversation', room_name: a.name })
  },
  '群組封存後再點：仍是失效': async w => {
    await w.invite('c1'); await w.accept(U2, WEB, 'c1')
    await w.db.query(`update relay.rooms set archived_at = now() where id = $1`, [w.g.id])
    assert.deepEqual(await w.preview(U2, WEB, 'c1'), { error: 'invite_used' })
  },
  '別人的網頁節點：看邀請被擋': async w => {
    await w.invite('c1')
    assert.deepEqual(await w.preview(U3, WEB, 'c1'), { error: 'forbidden' })
  },
}

test('#4399 實跑：已加入的人再點同一個邀請直接進群組；別人與退出的人照舊失效；只有網頁登入的帳號也能接受', { skip }, async () => {
  for (const [name, fn] of Object.entries(scenarios)) await (await openWorld(() => world()))(fn).catch(e => { e.message = `${name}：${e.message}`; throw e })
})

test('#4399 還原驗證：沒套本 migration 時，「再點用過的連結」「過期之後再點」「一對一升級」會紅，其餘仍綠', { skip }, async () => {
  const red = new Set(['同一個人再點用過的連結：看邀請與接受都回已加入與群組', '過期之後再點：已加入的照樣直接進群組', '一對一升級的邀請：再點回升級出的群組'])
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(false)))(fn).then(() => 'green', () => 'red')
    assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
})
