import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222100000_invite_cards.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const SIG12 = 'public.asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text, text, text, text, text)'
const SIG14 = 'public.asn_relay_group_invite_create(uuid, text, text, text, text, text, integer, text, text, text, text, text, integer, integer)'
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return code(sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length))
}
const lastDefiner = name => files.filter(f => f < F && new RegExp(`create or replace function\\s+public\\.${name}\\s*\\(`, 'i').test(readMigration(f))).at(-1)
const COPY = 'consent_version = i.consent_version,\n         ask_cards = i.ask_cards, exec_cards = i.exec_cards\n'
const FRESH = "  delete from relay.room_cards where room_id = v_room and member = '~u:' || p_user::text;\n"

test('#5896 靜態：以最後一版為底；接受邀請只多帶兩個張數；回復檔換回原樣；資料庫不寫預設值與上限', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(lastDefiner('asn_relay_group_invite_create'), '20261221920000_invite_perm.sql')
  assert.equal(lastDefiner('asn_relay_group_invite_accept'), '20261221940000_invite_rejoin.sql')
  const acc = fnOf(readMigration('20261221940000_invite_rejoin.sql'), 'asn_relay_group_invite_accept')
  const accTail = "   where room_id = v_room and member = '~u:' || p_user::text;\n"
  assert.ok(acc.includes(accTail))
  assert.equal(fnOf(mig, 'asn_relay_group_invite_accept'), acc.replace('consent_version = i.consent_version\n', COPY).replace(accTail, accTail + FRESH))
  assert.equal(fnOf(down, 'asn_relay_group_invite_accept'), acc)
  assert.equal(fnOf(down, 'asn_relay_group_invite_create'), fnOf(readMigration('20261221920000_invite_perm.sql'), 'asn_relay_group_invite_create'))
  assert.ok(mig.includes(`drop function if exists ${SIG12};`), '舊簽名先拿掉，不留兩個多載')
  assert.ok(mig.includes(`revoke all on function ${SIG14} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG14} to service_role;`))
  assert.ok(down.includes(`drop function if exists ${SIG14};`))
  assert.ok(down.includes(`grant execute on function ${SIG12} to service_role;`))
  const cardLines = code(mig).split('\n').filter(l => /cards/i.test(l)).join('\n')
  assert.doesNotMatch(cardLines, /\b(10|3|99)\b|cards_max|cards_default/i, '張數預設與上限只在 Edge 的 groups.ts')
  assert.match(down, /^drop table if exists relay\.room_cards;$/m)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', WEB = 'webu2a'
const hash = s => createHash('sha256').update(s).digest('hex')

async function world(sql = mig) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '受邀者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [] })
  const invite = (c, perm, ask, exec) => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: perm, p_ai_note: null, p_consent_version: perm && perm !== 'view' ? '2993-v9' : null,
    p_ask_cards: ask, p_exec_cards: exec,
  })
  const accept = c => rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash(c) })
  const member = async () => (await db.query('select ask_cards, exec_cards from relay.room_members where room_id = $1 and member = $2', [g.id, `~u:${U2}`])).rows[0]
  const inv = async c => (await db.query('select ask_cards, exec_cards from relay.person_invites where code_hash = $1', [hash(c)])).rows[0]
  return { db, g, invite, accept, member, inv }
}

const scenarios = {
  '能問的邀請：張數存在邀請上，加入後帶到成員列': async w => {
    assert.ok((await w.invite('c1', 'ask', 10, 3)).id)
    assert.deepEqual(await w.inv('c1'), { ask_cards: 10, exec_cards: 3 })
    assert.equal((await w.accept('c1')).room_id, w.g.id)
    assert.deepEqual(await w.member(), { ask_cards: 10, exec_cards: 3 })
  },
  '主人改過的張數照存': async w => {
    await w.invite('c1', 'do', 0, 7); await w.accept('c1')
    assert.deepEqual(await w.member(), { ask_cards: 0, exec_cards: 7 })
  },
  '只看或沒給權限：給了張數也存空': async w => {
    await w.invite('c1', 'view', 5, 5)
    assert.deepEqual(await w.inv('c1'), { ask_cards: null, exec_cards: null })
    await w.invite('c2', null, 5, 5)
    assert.deepEqual(await w.inv('c2'), { ask_cards: null, exec_cards: null })
    await w.accept('c1')
    assert.deepEqual(await w.member(), { ask_cards: null, exec_cards: null })
  },
  '負數一律回 bad_request': async w => {
    assert.deepEqual(await w.invite('c1', 'ask', -1, 3), { error: 'bad_request' })
    assert.deepEqual(await w.invite('c2', 'ask', 10, -1), { error: 'bad_request' })
  },
  '已加入的人再點同一個邀請：不重設張數': async w => {
    await w.invite('c1', 'ask', 10, 3); await w.accept('c1')
    await w.db.query('update relay.room_members set ask_cards = 2 where room_id = $1 and member = $2', [w.g.id, `~u:${U2}`])
    assert.equal((await w.accept('c1')).joined, true)
    assert.deepEqual(await w.member(), { ask_cards: 2, exec_cards: 3 })
  },
  '舊呼叫不帶張數：照常建立、加入，張數是空': async w => {
    await w.db.query("select public.asn_relay_group_invite_create($1, $2, 'room', $3, null, null, null, $4, 'asn', null, null, null)", [U1, PHN, w.g.id, hash('c1')])
    assert.equal((await w.accept('c1')).room_id, w.g.id)
    assert.deepEqual(await w.member(), { ask_cards: null, exec_cards: null })
  },
  '一對一升級的邀請：張數也存在邀請上，加入後帶到成員列': async w => {
    await w.db.query(`insert into relay.roster(node, name, engine, seen_at) values ('${PHN}', 'p01', 'claude', now())`)
    const r = await w.db.query("select public.asn_relay_group_invite_create($1, $2, 'conversation', null, $2, 'p01', 0, $3, 'line', 'ask', null, '2993-v9', 4, 1) r", [U1, PHN, hash('c9')])
    assert.ok(r.rows[0].r.id, JSON.stringify(r.rows[0].r))
    assert.deepEqual(await w.inv('c9'), { ask_cards: 4, exec_cards: 1 })
    const a = await w.accept('c9')
    const m = (await w.db.query('select ask_cards, exec_cards from relay.room_members where room_id = $1 and member = $2', [a.room_id, `~u:${U2}`])).rows[0]
    assert.deepEqual(m, { ask_cards: 4, exec_cards: 1 })
    const v = await w.db.query("select public.asn_relay_group_invite_create($1, $2, 'conversation', null, $2, 'p01', 0, $3, 'line', 'view', null, null, 4, 1) r", [U1, PHN, hash('c8')])
    assert.ok(v.rows[0].r.id)
    assert.deepEqual(await w.inv('c8'), { ask_cards: null, exec_cards: null })
  },
  '每個 AI 一列的餘額表：同一人對不同 AI 各一列；負數、非受邀者、重複列都被擋；網頁角色讀不到': async w => {
    const ins = (member, node, partner, ask, exec) => w.db.query('insert into relay.room_cards (room_id, member, ai_node, ai_partner, ask_cards, exec_cards) values ($1, $2, $3, $4, $5, $6)', [w.g.id, member, node, partner, ask, exec])
    const PA = 'p_aaaaaaaaaaaaaaaaaaaa', PB = 'p_bbbbbbbbbbbbbbbbbbbb'
    await ins(`~u:${U2}`, PHN, PA, 10, 3)
    await ins(`~u:${U2}`, PHN, PB, 4, 0)
    assert.deepEqual((await w.db.query('select ai_partner, ask_cards, exec_cards from relay.room_cards order by ai_partner')).rows,
      [{ ai_partner: PA, ask_cards: 10, exec_cards: 3 }, { ai_partner: PB, ask_cards: 4, exec_cards: 0 }])
    await assert.rejects(ins(`~u:${U2}`, PHN, PA, 1, 1))
    await assert.rejects(ins(`~u:${U2}`, PHN, 'p_cccccccccccccccccccc', -1, 0))
    await assert.rejects(ins(`${PHN}~p01`, PHN, 'p_cccccccccccccccccccc', 1, 1))
    assert.equal((await w.db.query("select relrowsecurity r from pg_class where oid = 'relay.room_cards'::regclass")).rows[0].r, true)
    assert.equal((await w.db.query("select has_table_privilege('authenticated', 'relay.room_cards', 'select') r")).rows[0].r, false)
  },
  '離開後拿新邀請再加入：舊的每個 AI 餘額清掉，從新邀請的張數算起': async w => {
    await w.invite('c1', 'ask', 10, 3); await w.accept('c1')
    await w.db.query("insert into relay.room_cards (room_id, member, ai_node, ai_partner, ask_cards, exec_cards) values ($1, $2, $3, 'p_aaaaaaaaaaaaaaaaaaaa', 0, 0)", [w.g.id, `~u:${U2}`, PHN])
    await w.db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [w.g.id, `~u:${U2}`])
    await w.invite('c2', 'ask', 5, 2)
    assert.equal((await w.accept('c2')).room_id, w.g.id)
    assert.deepEqual(await w.member(), { ask_cards: 5, exec_cards: 2 })
    assert.equal((await w.db.query('select count(*)::int n from relay.room_cards')).rows[0].n, 0)
  },
  '直接寫入負數被資料表擋下': async w => {
    await w.invite('c1', 'ask', 10, 3); await w.accept('c1')
    await assert.rejects(w.db.query('update relay.room_members set exec_cards = -1 where member = $1', [`~u:${U2}`]))
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await fn(await world(sql)).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}

test('#5896 實跑：能問以上的邀請記張數並帶到成員列；只看存空；負數被拒；再點不重設；舊呼叫照常', { skip }, async () => {
  await run(mig)
})

test('#5896 還原驗證：接受邀請拿掉「帶張數」那一段，帶到成員列的五條會紅，其餘仍綠', { skip }, async () => {
  const cut = mig.replace(COPY, 'consent_version = i.consent_version\n')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['能問的邀請：張數存在邀請上，加入後帶到成員列', '主人改過的張數照存', '已加入的人再點同一個邀請：不重設張數', '一對一升級的邀請：張數也存在邀請上，加入後帶到成員列', '離開後拿新邀請再加入：舊的每個 AI 餘額清掉，從新邀請的張數算起']))
})

test('#5896 還原驗證：建立邀請拿掉「只看存空」的判斷，只看的兩條會紅', { skip }, async () => {
  const cut = mig.replaceAll('case when v_cards then p_ask_cards end', 'p_ask_cards').replaceAll('case when v_cards then p_exec_cards end', 'p_exec_cards')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['只看或沒給權限：給了張數也存空', '一對一升級的邀請：張數也存在邀請上，加入後帶到成員列']))
})

test('#5896 還原驗證：接受邀請不清舊的每個 AI 餘額，重新加入那條會紅', { skip }, async () => {
  const cut = mig.replace(FRESH, '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['離開後拿新邀請再加入：舊的每個 AI 餘額清掉，從新邀請的張數算起']))
})
