import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261228050000_card_use_no_owner.sql'
const FN = 'public.asn_relay_room_card_use'
const SIG = `${FN}(text, text, text, bigint, text, integer, integer)`
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const before = files.filter(f => f < F)
const defOf = sql => {
  const i = sql.indexOf(`create or replace function ${FN}(`)
  assert.ok(i >= 0)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const prev = defOf(readMigration(before.filter(f => readMigration(f).includes(`create or replace function ${FN}(`)).at(-1)))
const OWNER_WAS = "if v_owner is null then return jsonb_build_object('error', 'forbidden'); end if;"

test('#5994 扣卡靜態：版本號沒撞；以最後一版為底，只換「查不到主人」的代碼；回復檔換回原樣；只給 service_role', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(prev.split(OWNER_WAS).length, 2)
  assert.equal(defOf(mig), prev.replace(OWNER_WAS, OWNER_WAS.replace('forbidden', 'no_owner')))
  assert.equal(defOf(down), prev)
  for (const sql of [mig, down]) {
    assert.ok(sql.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`))
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const NODE = 'wrk9b2', AI = `${NODE}~網站夥伴`, PID = 'p_' + '1'.repeat(20), GUEST = `~u:${U2}`

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of before) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${NODE}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${NODE}', '網站夥伴');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: NODE, p_name: '網站改版', p_ai: [AI] })
  await db.query("insert into relay.room_members(room_id, member, role, joined_via) values ($1, $2, 'member', 'manual')", [g.id, GUEST])
  const say = async body => Number((await db.query("select relay.room_append($1, $2, 'member', $3, array[$4]::text[], 'human', false, $5) s", [g.id, GUEST, body, AI, U2])).rows[0].s)
  const use = async (seq, kind = 'ask') => rpc('asn_relay_room_card_use', { p_node: NODE, p_partner_id: PID, p_room: g.id, p_seq: seq, p_kind: kind, p_ask_default: 10, p_exec_default: 3 })
  return {
    say, use,
    orphan: () => db.query('update relay.tenants set owner_user = null where id = $1', [T1]),
    leave: () => db.query('update relay.room_members set left_at = now() where room_id = $1 and member = $2', [g.id, GUEST]),
    logged: async () => (await db.query('select count(*)::int n from relay.room_card_log')).rows[0].n,
    cards: async () => (await db.query('select count(*)::int n from relay.ai_cards')).rows[0].n,
  }
}

const scenarios = {
  '查不到 AI 的主人：回 no_owner，不建張數、不記帳': async w => {
    const seq = await w.say('幫我看一下')
    await w.orphan()
    const was = [await w.cards(), await w.logged()]
    assert.deepEqual(await w.use(seq, 'exec'), { error: 'no_owner' })
    assert.deepEqual([await w.cards(), await w.logged()], was)
  },
  '問的人離開群組：照舊回 forbidden': async w => {
    const seq = await w.say('幫我看一下')
    await w.leave()
    const was = [await w.cards(), await w.logged()]
    assert.deepEqual(await w.use(seq, 'exec'), { error: 'forbidden' })
    assert.deepEqual([await w.cards(), await w.logged()], was)
  },
  '主人在、問的人在：照常扣一張': async w => {
    const seq = await w.say('幫我看一下')
    const was = await w.logged()
    const r = await w.use(seq, 'exec')
    assert.equal(r.remaining, 2)
    assert.ok(await w.logged() > was)
  },
}
const run = async (sql, red = []) => {
  for (const [name, fn] of Object.entries(scenarios)) {
    const got = await fn(await world(sql)).then(() => 'green', e => { if (red.includes(name)) return 'red'; e.message = `${name}：${e.message}`; throw e })
    assert.equal(got, red.includes(name) ? 'red' : 'green', name)
  }
}
const [NO_OWNER] = Object.keys(scenarios)

test('#5994 扣卡實跑：查不到主人、問的人離開、照常扣', { skip }, async () => {
  await run(mig)
})

test('#5994 扣卡還原驗證：代碼換回 forbidden，只有「查不到主人」會紅', { skip }, async () => {
  const cut = mig.replace("'no_owner'", () => "'forbidden'")
  assert.notEqual(cut, mig)
  await run(cut, [NO_OWNER])
})

test('#5994 扣卡回復檔：套用後再回復，查不到主人又回 forbidden', { skip }, async () => {
  const w = await world(mig + down)
  const seq = await w.say('幫我看一下')
  await w.orphan()
  assert.deepEqual(await w.use(seq, 'exec'), { error: 'forbidden' })
})
