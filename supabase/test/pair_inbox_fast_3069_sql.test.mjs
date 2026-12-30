import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { compatWorlds } from './_dm_world.mjs'
import { one, all, T1, PC, ME } from './_dm_fixture.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const ROOMS = 40, EACH = 500
const peer = i => `'p:p_' || lpad(to_hex(${i} + 4096), 20, '0')`, room = i => `'dm-' || lpad(to_hex(${i}), 20, '0')`

async function crowded() {
  const w = await world()
  await w.db.exec(`
    insert into relay.rooms(id, name, created_by, tenant_id, kind, pair_a, pair_b, last_seq)
      select ${room('i')}, 'x', 'x', '${T1}', 'pair', ${peer('i')}, '${ME}', ${EACH} from generate_series(1, ${ROOMS}) i;
    insert into relay.room_messages(room_id, seq, from_member, trust, body, at, from_kind, from_identity, legacy_id)
      select ${room('i')}, s, 'x', 'member', '內容', now() - interval '1 day', 'ai', ${peer('i')}, gen_random_uuid()
        from generate_series(1, ${ROOMS}) i, generate_series(1, ${EACH}) s;
    insert into relay.room_cursors(room_id, identity, node, delivered_seq, acked_seq) select ${room('i')}, '${ME}', '${PC}', ${EACH}, ${EACH} from generate_series(1, ${ROOMS}) i;
    analyze;`)
  const waiting = async () => {
    await w.db.exec('begin')
    try {
      const read = `select (seq_tup_read + coalesce(idx_tup_fetch, 0))::int from pg_stat_xact_user_tables where relid = 'relay.room_messages'::regclass`
      const before = await one(w.db, read)
      const rows = await all(w.db, `select room_id, seq::int from relay.dm_waiting('${PC}', null, null, null) order by 1, 2`)
      return { rows, touched: await one(w.db, read) - before }
    } finally { await w.db.exec('rollback') }
  }
  return { ...w, waiting }
}

test('#3069 收信只翻自己還沒收的：對話再多、都收過了就一則也不翻；來一封新的只翻那一封', { skip }, async () => {
  const w = await crowded()
  assert.equal(await one(w.db, `select count(*)::int from relay.pair_desks('${PC}', null, null)`), ROOMS, '這些對話都算這台的，不然什麼都沒量到')
  assert.deepEqual(await w.waiting(), { rows: [], touched: 0 })
  const id = await one(w.db, `select ${room(7)}`)
  await w.db.exec(`update relay.rooms set last_seq = ${EACH + 1} where id = '${id}';
    insert into relay.room_messages(room_id, seq, from_member, trust, body, from_kind, from_identity, legacy_id) values ('${id}', ${EACH + 1}, 'x', 'member', '新的', 'ai', ${peer(7)}, gen_random_uuid());`)
  const now = await w.waiting()
  assert.deepEqual(now.rows, [{ room_id: id, seq: EACH + 1 }])
  assert.ok(now.touched <= 2, `翻了 ${now.touched} 則`)
})

test('#3069 收信那支不開即時編譯：估出來的成本高，開了反而更慢', { skip }, async () => {
  const w = await world()
  assert.ok((await one(w.db, `select proconfig from pg_proc where oid = 'relay.dm_waiting(text,text,text,text[])'::regprocedure`)).includes('jit=off'))
})
