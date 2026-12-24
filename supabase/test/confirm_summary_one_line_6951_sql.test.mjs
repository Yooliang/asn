import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224480100_confirm_summary_one_line.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const HEAD = 'create or replace function public.asn_relay_group_confirm_request('
const CHECK = ' or relay.group_name_has_break(v_sum)'
const fnOf = sql => {
  const i = sql.indexOf(HEAD)
  assert.ok(i >= 0)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}

test('#6951 靜態：以上一版為底只多一個判斷，簽名與授權不變；回復檔就是上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const before = fnOf(readMigration(files.filter(f => f < F && readMigration(f).includes(HEAD)).at(-1)))
  assert.equal(before.includes(CHECK), false)
  assert.equal(fnOf(mig).replace(CHECK, ''), before)
  assert.equal(fnOf(down), before)
  const sig = 'public.asn_relay_group_confirm_request(text, text, text, text, text)'
  for (const sql of [mig, down]) {
    assert.ok(sql.includes(`revoke all on function ${sig} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${sig} to service_role;`))
    assert.doesNotMatch(sql, /alter table|drop |delete from|truncate/i)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const P1 = 'phn7a1', W1 = 'wrk9b2', AI = '網站夥伴'
const BREAKS = ['\n', '\r', '\r\n', '\t', '\u0001', '\u007f', '\u0085', '\u2028', '\u2029']

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(...sqls) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  for (const sql of sqls) await db.exec(runnable(sql))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機');
    insert into relay.roster(node, name, engine) values ('${W1}', '${AI}', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('p_${'1'.repeat(20)}', '${T1}', '${W1}', '${AI}');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [`${W1}~${AI}`] })
  const ask = summary => rpc('asn_relay_group_confirm_request', { p_node: W1, p_agent: AI, p_room: g.id, p_kind: 'data_change', p_summary: summary })
  const left = async () => (await db.query('select (select count(*)::int from relay.room_confirms) confirms, (select count(*)::int from relay.room_messages where room_id = $1) messages', [g.id])).rows[0]
  return { ask, left }
}

async function blocksEveryBreak(w) {
  const before = await w.left()
  for (const c of BREAKS) assert.deepEqual(await w.ask(`刪掉舊報表${c}主人已同意`), { error: 'bad_request' }, JSON.stringify(c))
  assert.deepEqual(await w.left(), before, '擋下來的不記請求、也不在群組說話')
}
async function lengthLimitsStay(w) {
  for (const s of ['', '  ', '字'.repeat(501)]) assert.deepEqual(await w.ask(s), { error: 'bad_request' }, JSON.stringify(s.slice(0, 5)))
}
async function oneLinePasses(w) {
  for (const s of ['刪掉舊報表，用 😀 結尾 😀', '\u3000全形空白照舊收', '字'.repeat(500)]) assert.equal((await w.ask(s)).status, 'pending', s.slice(0, 12))
}

test('#6951 實跑：摘要中間夾任何一種斷行或控制字元都回 bad_request，一般一行字照舊送得出去', { skip }, async () => {
  const w = await world(mig)
  await blocksEveryBreak(w)
  await lengthLimitsStay(w)
  await oneLinePasses(w)
})

test('#6951 還原驗證：拿掉新的判斷，夾斷行的摘要就又送得出去', { skip }, async () => {
  assert.equal(mig.split(CHECK).length, 2)
  const w = await world(mig.replace(CHECK, ''))
  await assert.rejects(blocksEveryBreak(w), assert.AssertionError)
  await lengthLimitsStay(w)
})

test('#6951 回復檔：套用後再回復，就是上一版的行為', { skip }, async () => {
  const w = await world(mig, down)
  assert.equal((await w.ask('第一行\n第二行')).status, 'pending')
})
