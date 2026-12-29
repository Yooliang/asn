import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'
import { PC, phone, PID, post, skip, U1, U2, world } from './_retry_world.mjs'

closeAtEnd()
const F = '20261229064100_reply_visible_unarchive_names_8737.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const fnOf = (sql, head) => {
  const i = sql.indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}

test('#8737 靜態：兩支函式簽名不變、只給 service_role；回復檔換回套用前的定義', () => {
  assert.equal(migrationFiles().filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(fnOf(down, 'public.asn_relay_room_post_reply'),
    fnOf(readMigration('20261224120500_room_post_client_id.sql'), 'public.asn_relay_room_post_reply'))
  assert.equal(fnOf(down, 'public.asn_relay_partner_archive'),
    fnOf(readMigration('20261228684200_unarchive_old_name_key.sql'), 'public.asn_relay_partner_archive'))
  assert.match(fnOf(mig, 'public.asn_relay_room_post_reply'), /m\.seq > rm\.visible_from_seq/)
  assert.match(fnOf(mig, 'public.asn_relay_partner_archive'), /from relay\.partner_names n where n\.partner_id = v_key/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
    assert.deepEqual(destructiveParts(sql), [])
    for (const fn of ['public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer, uuid, jsonb)',
      'public.asn_relay_partner_archive(text, uuid, text, text, text, boolean)']) {
      assert.ok(sql.includes(`revoke all on function ${fn} from public, anon, authenticated;`), fn)
      assert.ok(sql.includes(`grant execute on function ${fn} to service_role;`), fn)
    }
  }
})

test('#8737 回覆自己看不到的舊訊息：不點名原作者、不記引用；看得到時照舊點名並記引用', { skip }, async () => {
  const w = await world()
  const me = `~u:${U1}`
  const author = `~u:${U2}`
  const row = async body => (await w.db.query(
    'select mentions, reply_to_seq::int reply_to_seq from relay.room_messages where room_id = $1 and body = $2', [w.room, body])).rows[0]
  await w.db.query('update relay.room_members set visible_from_seq = $1 where room_id = $2 and member = $3', [w.asked, w.room, me])
  const hidden = await w.call('room_post', post(phone, { room: w.room, body: '回看不到的那則', reply_to: w.asked }))
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body))
  assert.deepEqual(await row('回看不到的那則'), { mentions: [], reply_to_seq: null })
  await w.db.query('update relay.room_members set visible_from_seq = $1 where room_id = $2 and member = $3', [w.asked - 1, w.room, me])
  const seen = await w.call('room_post', post(phone, { room: w.room, body: '回看得到的那則', reply_to: w.asked }))
  assert.equal(seen.status, 200, JSON.stringify(seen.body))
  assert.deepEqual(await row('回看得到的那則'), { mentions: [author], reply_to_seq: w.asked })
})

test('#8737 封存後改名再取消封存：以前名字的舊鍵一起拿掉，同名新開的不會是已封存；舊名現在是別人在用就不動那把鍵', { skip }, async () => {
  const w = await world()
  const other = 'p_' + '2'.repeat(20)
  const keys = async () => (await w.db.query('select key from relay.partner_archives order by key')).rows.map(r => r.key)
  const unarchive = async () => {
    const r = await w.rpc('asn_relay_partner_archive',
      { p_actor: PC, p_signed_user: U1, p_node: PC, p_name: 'p01', p_partner_id: PID, p_archived: false })
    assert.deepEqual(r.data, { ok: true, archived: false }, JSON.stringify(r))
  }
  await w.db.exec(`insert into relay.partner_names(partner_id, name) values ('${PID}', '舊名字');
    insert into relay.partners(partner_id, tenant_id, node, current_name)
      select '${other}', tenant_id, node, '舊名字' from relay.partners where partner_id = '${PID}';
    insert into relay.partner_archives(tenant_id, key, node, name, archived_by)
      select tenant_id, k, node, n, node from relay.partners,
        (values ('${PID}', 'p01'), ('n:wrk9b2/p01', 'p01'), ('n:wrk9b2/舊名字', '舊名字'), ('n:wrk9b2/別人', '別人')) as v(k, n)
      where partner_id = '${PID}'`)
  await unarchive()
  assert.deepEqual(await keys(), ['n:wrk9b2/別人', 'n:wrk9b2/舊名字'], '舊名現在是另一位在用，那把鍵留著；別人的鍵不動')
  await w.db.exec(`update relay.partners set current_name = null where partner_id = '${other}'`)
  await unarchive()
  assert.deepEqual(await keys(), ['n:wrk9b2/別人'], '舊名沒人在用時，取消封存連以前名字的舊鍵一起拿掉')
})
