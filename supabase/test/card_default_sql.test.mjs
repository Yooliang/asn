import { track, closeAtEnd, fastPGlite, openWorld } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222150000_card_default.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const GET = 'public.asn_relay_card_default_get(text)'
const SET = 'public.asn_relay_group_card_default_set(uuid, text, integer, integer, integer)'

test('#5959 靜態：讀與設兩支只給 service_role；設之前先認本人擁有這台設備；回復檔兩支都拿掉', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual([...mig.matchAll(/create or replace function\s+([\w.]+)\s*\(/g)].map(m => m[1]), ['public.asn_relay_card_default_get', 'public.asn_relay_group_card_default_set'])
  for (const sig of [GET, SET]) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), sig)
  }
  assert.equal((mig.match(/SECURITY DEFINER SET search_path to ''/g) ?? []).length, 2)
  const body = mig.slice(mig.indexOf('asn_relay_group_card_default_set('))
  assert.ok(body.indexOf('asn_user_owns_node(p_user, p_node)') < body.indexOf('update relay.tenants'), '先認本人，才改帳號上的預設')
  assert.doesNotMatch(mig, /\b(10|99)\b/, '預設張數與上限由 Edge 傳進來')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', M2 = 'mei4e5', R3 = 'thr5d6', OLD = 'old8f9'
const AI3 = `${R3}~路人AI`, PID3 = 'p_' + '3'.repeat(20)
const ASKER = `~u:${U2}`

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
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${M2}', '小美的電腦', 'k5', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '電腦'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦'),
      ('${OLD}', '阿凱的舊電腦', 'k6', 'bell-old', 'member', '${T3}', '${U3}', 'revoked', '電腦');
    insert into relay.roster(node, name, engine) values ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const set = (user, node, ask, exec, max = 99) => rpc('asn_relay_group_card_default_set', { p_user: user, p_node: node, p_ask: ask, p_exec: exec, p_max: max })
  const get = node => rpc('asn_relay_card_default_get', { p_node: node })
  const tenant = async id => {
    const r = (await db.query('select card_ask_default a, card_exec_default e from relay.tenants where id = $1', [id])).rows[0]
    return [r.a, r.e]
  }
  return { db, rpc, set, get, tenant }
}

const scenarios = {
  '本人設自己的預設：存在帳號上，讀得回來；0 也可以': async w => {
    assert.deepEqual(await w.get(R3), { ask: null, exec: null }, '沒設過是空的，Edge 補 10／3')
    assert.deepEqual(await w.set(U3, R3, 4, 0), { ask: 4, exec: 0 })
    assert.deepEqual(await w.tenant(T3), [4, 0])
    assert.deepEqual(await w.get(R3), { ask: 4, exec: 0 })
    assert.deepEqual(await w.set(U3, R3, 0, 99), { ask: 0, exec: 99 })
    assert.deepEqual(await w.get(R3), { ask: 0, exec: 99 })
  },
  '別人改不到：拿別人的設備回 forbidden，帳號上的預設不動': async w => {
    assert.deepEqual(await w.set(U1, R3, 1, 1), { error: 'forbidden' })
    assert.deepEqual(await w.set(U3, P1, 1, 1), { error: 'forbidden' })
    assert.deepEqual(await w.tenant(T3), [null, null])
    assert.deepEqual(await w.tenant(T1), [null, null])
  },
  '撤銷的設備：設回 forbidden，讀回空': async w => {
    assert.deepEqual(await w.set(U3, OLD, 1, 1), { error: 'forbidden' })
    assert.deepEqual(await w.get(OLD), { ask: null, exec: null })
    assert.deepEqual(await w.get('nosuch'), { ask: null, exec: null })
  },
  '負數、超過上限、空值：bad_request，不改': async w => {
    for (const [a, e, m] of [[-1, 0, 99], [0, -1, 99], [100, 0, 99], [0, 100, 99], [null, 1, 99], [1, null, 99], [1, 1, null], [1, 1, 0]]) {
      assert.deepEqual(await w.set(U3, R3, a, e, m), { error: 'bad_request' }, JSON.stringify([a, e, m]))
    }
    assert.deepEqual(await w.tenant(T3), [null, null])
  },
  '整條路：主人設了預設，別人第一次問他的 AI 就從這個張數開始扣': async w => {
    const g = await w.rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [] })
    assert.ok(g.id, JSON.stringify(g))
    for (const k of [ASKER, AI3]) await w.db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, k])
    assert.deepEqual(await w.set(U3, R3, 4, 0), { ask: 4, exec: 0 })
    const seq = (await w.db.query("select relay.room_append($1, $2, 'member', $3, $5::text[], 'human', false, $4) s", [g.id, ASKER, '路人幫我看一下', U2, [AI3]])).rows[0].s
    const use = kind => w.rpc('asn_relay_room_card_use', { p_node: R3, p_partner_id: PID3, p_room: g.id, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
    assert.deepEqual(await use('exec'), { error: 'card_empty' })
    assert.equal((await use('ask')).remaining, 3)
    const r = (await w.db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [PID3, U2])).rows[0]
    assert.deepEqual([r.ask_cards, r.exec_cards], [3, 0])
    assert.deepEqual(await w.set(U3, R3, 9, 9), { ask: 9, exec: 9 })
    const again = (await w.db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [PID3, U2])).rows[0]
    assert.deepEqual([again.ask_cards, again.exec_cards], [3, 0], '改預設只影響之後新建立的，已經有的不變')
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

test('#5959 情境：本人設預設、別人改不到、不合法被拒、設了之後扣卡從這個張數開始', { skip }, async () => run(mig))

test('#5959 還原驗證：拿掉「本人擁有這台設備」，別人改不到那兩條會紅', { skip }, async () => {
  const cut = mig.replace("  if not public.asn_user_owns_node(p_user, p_node) then return jsonb_build_object('error', 'forbidden'); end if;\n", '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['別人改不到：拿別人的設備回 forbidden，帳號上的預設不動', '撤銷的設備：設回 forbidden，讀回空']))
})

test('#5959 還原驗證：拿掉張數檢查，不合法那條會紅', { skip }, async () => {
  const cut = mig.replace(' or p_ask < 0 or p_ask > p_max', '').replace(' or p_exec < 0 or p_exec > p_max', '')
  assert.notEqual(cut, mig)
  await run(cut, new Set(['負數、超過上限、空值：bad_request，不改']))
})

test('#5959 還原驗證：沒套這張，設與讀都不在', { skip }, async () => {
  const w = await world('')
  await assert.rejects(w.set(U3, R3, 1, 1), /asn_relay_group_card_default_set/)
  await assert.rejects(w.get(R3), /asn_relay_card_default_get/)
})

test('#5959 回復檔：先設了預設再跑回復檔，兩支都不在，帳號上已設的張數還在', { skip }, async () => {
  const w = await world(mig)
  assert.deepEqual(await w.set(U3, R3, 4, 0), { ask: 4, exec: 0 })
  await w.db.exec(down)
  await assert.rejects(w.set(U3, R3, 1, 1), /asn_relay_group_card_default_set/)
  await assert.rejects(w.get(R3), /asn_relay_card_default_get/)
  assert.deepEqual(await w.tenant(T3), [4, 0])
})
