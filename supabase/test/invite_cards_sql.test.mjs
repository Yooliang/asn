import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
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

const APPLY_HEAD = "   where room_id = v_room and member = '~u:' || p_user::text;\n  if i.ask_cards is not null or i.exec_cards is not null then\n"
const ADD = `      set ask_cards = relay.ai_cards.ask_cards + excluded.ask_cards,
          exec_cards = relay.ai_cards.exec_cards + excluded.exec_cards,`

test('#5896 靜態：以最後一版為底；接受邀請只多「把張數加到邀請人每個 AI 的額度」那段；回復檔換回原樣；資料庫不寫預設值與上限', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(lastDefiner('asn_relay_group_invite_create'), '20261221920000_invite_perm.sql')
  assert.equal(lastDefiner('asn_relay_group_invite_accept'), '20261221940000_invite_rejoin.sql')
  const acc = fnOf(readMigration('20261221940000_invite_rejoin.sql'), 'asn_relay_group_invite_accept')
  const now = fnOf(mig, 'asn_relay_group_invite_accept')
  assert.deepEqual(acc.split('\n').filter(l => !now.split('\n').includes(l)), [], '舊的每一行都還在')
  assert.ok(now.includes(APPLY_HEAD))
  assert.equal(fnOf(down, 'asn_relay_group_invite_accept'), acc)
  assert.equal(fnOf(down, 'asn_relay_group_invite_create'), fnOf(readMigration('20261221920000_invite_perm.sql'), 'asn_relay_group_invite_create'))
  assert.ok(mig.includes(`drop function if exists ${SIG12};`), '舊簽名先拿掉，不留兩個多載')
  assert.ok(mig.includes(`revoke all on function ${SIG14} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function ${SIG14} to service_role;`))
  assert.ok(mig.includes('revoke all on function relay.ai_owner(text) from public, anon, authenticated;'))
  assert.ok(down.includes(`drop function if exists ${SIG14};`))
  assert.ok(down.includes(`grant execute on function ${SIG12} to service_role;`))
  const cardLines = code(mig).split('\n').filter(l => /cards|default/i.test(l)).join('\n')
  assert.doesNotMatch(cardLines, /\b(10|3|99)\b|cards_max/i, '張數預設與上限只在 Edge 的 card_quota.ts')
  for (const line of ['drop function if exists relay.ai_owner(text);', 'drop table if exists relay.ai_cards;', 'alter table relay.tenants drop column if exists card_ask_default, drop column if exists card_exec_default;']) {
    assert.ok(down.includes(line), line)
  }
  assert.doesNotMatch(mig, /alter table relay\.room_members/, '額度跟著「AI × 人」走，不記在群組成員列')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const PHN = 'phn7a1', W1 = 'wrk9b2', R3 = 'thr5d6', WEB = 'webu2a'
const PID = 'p_' + '1'.repeat(20), PID2 = 'p_' + '2'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const hash = s => createHash('sha256').update(s).digest('hex')

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql = mig) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '受邀者'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, machine, status, tenant_id, owner_user, platform, created_via)
      values ('${WEB}', 'LINE', 'web:x', 'bell-web', 'web', 'member', 'LINE', 'active', '${T2}', '${U2}', 'web', 'web-login');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${W1}', '另一位', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values
      ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID2}', '${T1}', '${W1}', '另一位'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~網站夥伴`, `${W1}~另一位`] })
  assert.ok(g.id, JSON.stringify(g))
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, `${R3}~路人AI`])
  const invite = (c, perm, ask, exec) => rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash(c),
    p_invitee: 'line', p_perm: perm, p_ai_note: null, p_consent_version: perm && perm !== 'view' ? '2993-v9' : null,
    p_ask_cards: ask, p_exec_cards: exec,
  })
  const accept = c => rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: WEB, p_code_hash: hash(c) })
  const quota = async () => Object.fromEntries((await db.query('select ai_partner, ai_node, ask_cards, exec_cards from relay.ai_cards where user_id = $1 order by ai_partner', [U2])).rows
    .map(r => [r.ai_partner, [r.ask_cards, r.exec_cards]]))
  const inv = async c => (await db.query('select ask_cards, exec_cards from relay.person_invites where code_hash = $1', [hash(c)])).rows[0]
  return { db, g, invite, accept, quota, inv }
}

const scenarios = {
  '能問的邀請：張數存在邀請上，加入時給邀請人在群組裡的每個 AI 各建一份，別人的 AI 不建': async w => {
    assert.ok((await w.invite('c1', 'ask', 10, 3)).id)
    assert.deepEqual(await w.inv('c1'), { ask_cards: 10, exec_cards: 3 })
    assert.equal((await w.accept('c1')).room_id, w.g.id)
    assert.deepEqual(await w.quota(), { [PID]: [10, 3], [PID2]: [10, 3] })
  },
  '主人改過的張數照存照建': async w => {
    await w.invite('c1', 'do', 0, 7); await w.accept('c1')
    assert.deepEqual(await w.quota(), { [PID]: [0, 7], [PID2]: [0, 7] })
  },
  '已經有額度的人：新邀請的張數加上去，不蓋掉': async w => {
    await w.db.query("insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 2, 0)", [PID, U2, W1])
    await w.invite('c1', 'ask', 10, 3); await w.accept('c1')
    assert.deepEqual(await w.quota(), { [PID]: [12, 3], [PID2]: [10, 3] })
  },
  '同一份邀請再點一次：只加一次': async w => {
    await w.invite('c1', 'ask', 10, 3); await w.accept('c1')
    assert.equal((await w.accept('c1')).joined, true)
    assert.deepEqual(await w.quota(), { [PID]: [10, 3], [PID2]: [10, 3] })
  },
  '卡片不看權限：只看的邀請也存張數、加入時建額度；填 0 就是 0': async w => {
    await w.invite('c1', 'view', 0, 0)
    assert.deepEqual(await w.inv('c1'), { ask_cards: 0, exec_cards: 0 })
    await w.accept('c1')
    assert.deepEqual(await w.quota(), { [PID]: [0, 0], [PID2]: [0, 0] })
  },
  '負數一律回 bad_request': async w => {
    assert.deepEqual(await w.invite('c1', 'ask', -1, 3), { error: 'bad_request' })
    assert.deepEqual(await w.invite('c2', 'ask', 10, -1), { error: 'bad_request' })
  },
  '舊呼叫不帶張數：照常建立、加入，不建額度': async w => {
    await w.db.query("select public.asn_relay_group_invite_create($1, $2, 'room', $3, null, null, null, $4, 'asn', null, null, null)", [U1, PHN, w.g.id, hash('c1')])
    assert.equal((await w.accept('c1')).room_id, w.g.id)
    assert.deepEqual(await w.quota(), {})
  },
  '一對一升級的邀請：加入後給那個 AI 建一份': async w => {
    const r = await w.db.query("select public.asn_relay_group_invite_create($1, $2, 'conversation', null, $3, '網站夥伴', 0, $4, 'line', 'ask', null, '2993-v9', 4, 1) r", [U1, PHN, W1, hash('c9')])
    assert.ok(r.rows[0].r.id, JSON.stringify(r.rows[0].r))
    assert.deepEqual(await w.inv('c9'), { ask_cards: 4, exec_cards: 1 })
    const a = await w.accept('c9')
    assert.ok(a.room_id && a.room_id !== w.g.id, JSON.stringify(a))
    assert.deepEqual(await w.quota(), { [PID]: [4, 1] })
  },
  '群組成員還記著已刪掉的夥伴編號：加入照常，那位不建額度，其他 AI 照建': async w => {
    assert.equal((await w.db.query('select count(*)::int n from relay.room_members where room_id = $1 and partner_id = $2', [w.g.id, PID])).rows[0].n, 1)
    await w.db.query('delete from relay.partners where partner_id = $1', [PID])
    await w.invite('c1', 'ask', 10, 3)
    assert.equal((await w.accept('c1')).room_id, w.g.id)
    assert.deepEqual(await w.quota(), { [PID2]: [10, 3] })
  },
  '額度表與主人預設：同一人對同一 AI 只有一份；負數被擋；網頁角色讀不到': async w => {
    const ins = (pid, ask, exec) => w.db.query('insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, $4, $5)', [pid, U2, W1, ask, exec])
    await ins(PID, 1, 1)
    await assert.rejects(ins(PID, 2, 2))
    await assert.rejects(ins(PID2, -1, 0))
    await assert.rejects(w.db.query('update relay.tenants set card_ask_default = -1 where id = $1', [T1]))
    await w.db.query('update relay.tenants set card_ask_default = 20, card_exec_default = 0 where id = $1', [T1])
    assert.equal((await w.db.query("select relrowsecurity r from pg_class where oid = 'relay.ai_cards'::regclass")).rows[0].r, true)
    assert.equal((await w.db.query("select has_table_privilege('authenticated', 'relay.ai_cards', 'select') r")).rows[0].r, false)
    assert.equal((await w.db.query('select relay.ai_owner($1) u', [W1])).rows[0].u, U1)
  },
  '夥伴或受邀者的帳號刪掉時，那一份額度跟著刪；不存在的夥伴或帳號建不了': async w => {
    const U4 = '44444444-4444-4444-4444-444444444444'
    await w.db.query("insert into auth.users(id, email) values ($1, 'd@x.y')", [U4])
    const ins = (pid, user) => w.db.query('insert into relay.ai_cards (ai_partner, user_id, ai_node, ask_cards, exec_cards) values ($1, $2, $3, 1, 1)', [pid, user, W1])
    await ins(PID, U4)
    await ins(PID2, U4)
    await assert.rejects(ins('p_' + '9'.repeat(20), U4))
    await assert.rejects(ins(PID, '55555555-5555-5555-5555-555555555555'))
    const left = async () => (await w.db.query('select ai_partner from relay.ai_cards where user_id = $1 order by ai_partner', [U4])).rows.map(r => r.ai_partner)
    await w.db.query('delete from relay.partners where partner_id = $1', [PID])
    assert.deepEqual(await left(), [PID2])
    await w.db.query('delete from auth.users where id = $1', [U4])
    assert.deepEqual(await left(), [])
  },
}

const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const outcome = await (await openWorld(() => world(sql)))(fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red) assert.equal(outcome, red.has(name) ? 'red' : 'green', name)
  }
}

test('#5896 實跑：邀請存張數，加入時加到邀請人每個 AI 的額度；不看權限；負數被拒；再點只加一次；舊呼叫照常', { skip }, async () => {
  await run(mig)
})

test('#5896 還原驗證：已有額度時改成蓋掉，「加上去」那條會紅', { skip }, async () => {
  const cut = mig.replace(ADD, `      set ask_cards = excluded.ask_cards,
          exec_cards = excluded.exec_cards,`)
  assert.notEqual(cut, mig)
  await run(cut, new Set(['已經有額度的人：新邀請的張數加上去，不蓋掉']))
})

test('#5896 還原驗證：拿掉兩個外鍵，刪夥伴與刪帳號那條會紅', { skip }, async () => {
  const cut = mig.replace(/\n  constraint ai_cards_(partner|user)_fkey [^\n]*/g, '')
  assert.equal(cut.split('\n').length, mig.split('\n').length - 2)
  await run(cut, new Set(['夥伴或受邀者的帳號刪掉時，那一份額度跟著刪；不存在的夥伴或帳號建不了']))
})

test('#5896 還原驗證：拿掉「夥伴還在夥伴表」那條，成員記著已刪的夥伴編號時加入整支失敗', { skip }, async () => {
  const cut = mig.replace('\n       and exists (select 1 from relay.partners p where p.partner_id = a.pid)', '')
  assert.equal(cut.split('\n').length, mig.split('\n').length - 1)
  await run(cut, new Set(['群組成員還記著已刪掉的夥伴編號：加入照常，那位不建額度，其他 AI 照建']))
})

test('#5896 還原驗證：拿掉「只算邀請人的 AI」，別人的 AI 也被建額度，第一條會紅', { skip }, async () => {
  const cut = mig.replace(' and relay.ai_owner(a.node) = i.created_by_user', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['能問的邀請：張數存在邀請上，加入時給邀請人在群組裡的每個 AI 各建一份，別人的 AI 不建', '主人改過的張數照存照建', '已經有額度的人：新邀請的張數加上去，不蓋掉', '同一份邀請再點一次：只加一次', '卡片不看權限：只看的邀請也存張數、加入時建額度；填 0 就是 0', '群組成員還記著已刪掉的夥伴編號：加入照常，那位不建額度，其他 AI 照建']))
})
