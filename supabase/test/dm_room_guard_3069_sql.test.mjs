import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, readMigration, runnable } from '../tools/schema-lib.mjs'
import { dmFixture, one, all, U1, T1, W1, W2, PHN, P1, P2, ME, AI1, AI2 } from './_dm_fixture.mjs'

closeAtEnd()
const F = '20261225005000_room_pair_guard.sql'
const TABLES = '20261224010000_dm_room_schema.sql'
const sql = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()
const TMP = 'p_0000000000000000000a', NEW = `p:${TMP}`

async function talk(peers = [[ME, AI1]]) {
  const { db, rpc } = await open()
  const rooms = []
  for (const [a, b] of peers) {
    const id = await one(db, `select relay.pair_room($1, $2, '${T1}', '${U1}')`, [a, b])
    await db.query(`select relay.room_append($1, '~' || $2, 'member', '內容', '{}', 'ai', false, null)`, [id, b])
    await db.query('update relay.room_messages set from_identity = $2 where room_id = $1', [id, b])
    rooms.push(id)
  }
  return { db, rpc, rooms }
}
const ends = (db, id) => all(db, 'select kind, pair_a, pair_b from relay.rooms where id = $1', [id]).then(r => r[0])

test('#3069 格式不對的身分建不了兩人對話；拿掉格式檢查就建得起來', { skip }, async () => {
  const { db } = await open()
  let n = 0
  const make = (a, b) => db.query(`insert into relay.rooms(id, name, created_by, tenant_id, kind, pair_a, pair_b) values ('dm-' || lpad($1::text, 20, '0'), '兩人對話', 'x', '${T1}', 'pair', $2, $3)`, [++n, a, b])
  const bad = [[`${W1}~p01`.toUpperCase(), ME], ['p:p_1', ME], [AI1, 'u:nobody'], ['n:', ME], ['g:abc', ME], [AI1, `${ME} `]]
  for (const [a, b] of bad) {
    assert.equal(await one(db, `select $1::text < $2::text collate "C"`, [a, b]), true, '前提：順序是對的，只有格式不對')
    await assert.rejects(make(a, b), /rooms_pair_check/, JSON.stringify([a, b]))
  }
  await make(AI1, ME)
  const src = /add constraint rooms_pair_check check \([\s\S]*? end\)/.exec(readMigration(TABLES))[0]
  const cut = src.replace(/\s+and relay\.dm_identity_ok\(pair_a\) and relay\.dm_identity_ok\(pair_b\)/, '')
  assert.notEqual(cut, src)
  await db.exec(`alter table relay.rooms drop constraint rooms_pair_check, ${cut}`)
  for (const [a, b] of bad) await make(a, b)
})

const DIRECT = {
  換掉一端: (id, db) => db.query('update relay.rooms set pair_a = $2 where id = $1', [id, AI2]),
  兩人改成群組: (id, db) => db.query(`update relay.rooms set kind = 'group', pair_a = null, pair_b = null where id = $1`, [id]),
  群組改成兩人: async (id, db, rpc) => {
    const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
    await db.exec('alter table relay.rooms drop constraint rooms_pair_id_check')
    await db.query(`update relay.rooms set kind = 'pair', pair_a = $2, pair_b = $3 where id = $1`, [g.id, AI2, ME])
  },
  連成員一起換但訊息沒換: (id, db) => db.transaction(async tx => {
    await tx.query('update relay.rooms set pair_a = $2 where id = $1', [id, AI2])
    await tx.query('update relay.room_members set identity = $2 where room_id = $1 and identity = $3', [id, AI2, AI1])
  }),
}
for (const [why, change] of Object.entries(DIRECT)) test(`#3069 兩人對話建好之後，類型與兩端不能直接改：${why}；拿掉守門就改得動`, { skip }, async () => {
  const a = await talk()
  const before = await ends(a.db, a.rooms[0])
  await assert.rejects(change(a.rooms[0], a.db, a.rpc), /pair_ends_fixed/)
  assert.deepEqual(await ends(a.db, a.rooms[0]), before)
  assert.equal(await one(a.db, `select count(*)::int from relay.rooms where kind = 'pair'`), 1)
  const b = await talk()
  await b.db.exec('drop trigger rooms_pair_guard on relay.rooms')
  await change(b.rooms[0], b.db, b.rpc)
})

const quiet = async cut => {
  const { db } = await open()
  if (cut) {
    assert.equal(sql.split(cut[0]).length, 2, cut[0])
    await db.exec(/create or replace function relay\.rooms_pair_guard\(\)[\s\S]*?\$function\$;/.exec(sql.replace(cut[0], () => cut[1]))[0])
  }
  return { db, id: await one(db, `select relay.pair_room($1, $2, '${T1}', '${U1}')`, [ME, AI1]) }
}
const ALONE = [
  ['還沒有訊息就直接換一端，只有成員對不上看得出來', "array[r.pair_a, r.pair_b]::text[] is distinct from (select array_agg(m.identity::text order by m.identity) from relay.room_members m where m.room_id = r.id)", 'false',
    (db, id) => db.query('update relay.rooms set pair_a = $2 where id = $1', [id, AI2])],
  ['還沒有訊息、連成員的身分一起清掉，只有類型看得出來', 'new.kind is distinct from old.kind or ', '',
    (db, id) => db.transaction(async tx => {
      await tx.query(`update relay.rooms set kind = 'group', pair_a = null, pair_b = null where id = $1`, [id])
      await tx.query('update relay.room_members set identity = null where room_id = $1', [id])
    })],
]
for (const [why, from, to, change] of ALONE) test(`#3069 守門的每個條件都單獨擋得住：${why}`, { skip }, async () => {
  const a = await quiet()
  await assert.rejects(change(a.db, a.id), /pair_ends_fixed/)
  const b = await quiet([from, to])
  await change(b.db, b.id)
})

test('#3069 接班那條合法的路照走：換身分、併進前任、只剩自己的封存都過；其他欄位照常改', { skip }, async () => {
  const s = await talk()
  const { db } = s
  await db.query(`update relay.rooms set name = '兩人對話', last_seq = last_seq, kind = kind, pair_a = pair_a where id = $1`, [s.rooms[0]])
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${TMP}', '${T1}', '${W2}', '新窗')`)
  for (const [a, b] of [[ME, NEW], [AI2, NEW], [AI1, NEW]]) await one(db, `select relay.pair_room($1, $2, '${T1}', '${U1}')`, [a, b])
  await db.exec(`delete from relay.roster where name = 'p01'`)
  assert.equal((await s.rpc('asn_relay_partner_succeed', { p_user: U1, p_caller: PHN, p_predecessor: P1, p_node: W2, p_name: '新窗' })).ok, true)
  assert.deepEqual(await all(db, `select pair_a, pair_b, archived_at is not null as gone from relay.rooms where kind = 'pair' order by 3, 1, 2`), [
    { pair_a: AI1, pair_b: AI2, gone: false }, { pair_a: AI1, pair_b: ME, gone: false }, { pair_a: AI1, pair_b: NEW, gone: true }])
})

test('#3069 兩支守門的觸發器函式誰都不能直接執行；資料庫預設放行時，拿掉收回那一句就會放出去', { skip }, async () => {
  const { db } = await open()
  const allowed = async fn => (await all(db, `select r from unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, $1::regprocedure, 'execute')`, [fn])).map(x => x.r)
  const bodies = {
    'relay.rooms_pair_guard()': sql,
    'relay.room_members_pair_guard()': readMigration(TABLES),
  }
  await db.exec('alter default privileges grant execute on functions to public')
  for (const [fn, src] of Object.entries(bodies)) {
    assert.deepEqual(await allowed(fn), [], fn)
    const make = new RegExp(`create or replace function ${fn.replace(/[.()]/g, '\\$&')}[\\s\\S]*?\\$function\\$;\\n`).exec(src)[0]
    const take = src.split('\n').filter(l => l.startsWith(`revoke all on function ${fn} from`)).join('\n')
    assert.ok(take, `${fn} 要收回執行權`)
    await db.exec(`drop function ${fn} cascade; ${make} ${take}`)
    assert.deepEqual(await allowed(fn), [], fn)
    await db.exec(`drop function ${fn}; ${make}`)
    assert.equal((await allowed(fn)).length, 3, '前提：預設放行時不收回就叫得動')
  }
})

test('#3069 靜態與回復檔：不動資料、等不到鎖就放棄；退回之後和套用前一樣，可以再套', { skip }, async () => {
  assert.deepEqual(destructiveParts(sql), [])
  for (const s of [sql, down]) assert.match(s, /^begin;\n\nset local lock_timeout = '5s';$/m)
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const { db } = await open({ upto: F })
  const before = await one(db, snapshot)
  await db.exec(runnable(sql))
  assert.notDeepEqual(await one(db, snapshot), before)
  await db.exec(down)
  assert.deepEqual(await one(db, snapshot), before)
  await db.exec(runnable(sql))
})
