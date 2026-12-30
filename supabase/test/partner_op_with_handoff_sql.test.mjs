import { P, PC, PC2, U1, boot, one, read, rows, skip } from './_partner_sync_boot.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const F = '20261229831000_partner_op_with_handoff.sql'
const mig = read(F)
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PID = P(1917)

async function rig() {
  const db = await boot(f => f < F)
  await db.exec(`
    update relay.nodes set launcher = '{"profiles":[]}' where id = '${PC2}';
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) select '${PID}', tenant_id, id, 'Gemini', 'gemini' from relay.nodes where id = '${PC2}';
    insert into relay.roster(node, name, engine, seen_at) values ('${PC2}', 'Gemini', 'gemini', now());`)
  const bodies = () => rows(db, "select oid::regprocedure::text fn, pg_get_functiondef(oid) d, proacl::text acl from pg_proc where proname in ('asn_relay_partner_op', 'asn_relay_partner_op_pending') order by 1")
  const send = (op, model = null) => one(db, "public.asn_relay_partner_op(p_actor => $1, p_signed_user => $2, p_node => $3, p_name => null, p_op => $4, p_new_name => null, p_model => $5, p_note => null, p_partner_id => $6)", [PC, U1, PC2, op, model, PID])
  const take = () => one(db, 'public.asn_relay_partner_op_pending($1)', [PC2])
  const takeAgain = async () => {
    await db.exec('select pg_sleep(0.002)')
    return one(db, 'public.asn_relay_partner_op_pending(p_node => $1, p_again => true)', [PC2])
  }
  const over = () => db.exec("update relay.partner_ops set status = 'ok', done_at = now()")
  return { db, bodies, send, take, takeAgain, over }
}

test('#1917 實跑：新畫面說要先寫交接，電腦端取待辦時看得到；舊畫面沒說就是沒有；別的動作帶了也不算', { skip }, async () => {
  const { db, send, take, over } = await rig()
  await db.exec(mig)
  for (const [op, model, want] of [['handover', 'with_handoff', true], ['handover', null, false], ['new_chat', 'with_handoff', false]]) {
    assert.ok((await send(op, model)).id)
    const [got] = await take()
    assert.deepEqual([got.op, got.with_handoff], [op, want])
    await over()
  }
})

test('#1917 #8683 實跑：電腦端沒收到再領一次，換班還是帶著「先寫交接」；沒說的照舊沒有', { skip }, async () => {
  const { db, send, takeAgain, over } = await rig()
  await db.exec(mig)
  for (const [model, want] of [['with_handoff', true], [null, false]]) {
    assert.ok((await send('handover', model)).id)
    const seen = [...await takeAgain(), ...await takeAgain()]
    assert.deepEqual(seen.map(o => [o.op, o.again, o.with_handoff]), [['handover', false, want], ['handover', true, want]])
    await over()
  }
})

test('#1917 #8683 實跑：三支函式都換到，只有後台能呼叫；重跑不變；回復檔換得回原樣，再回復重領那一支也行', { skip }, async () => {
  const { db, bodies, send, take } = await rig()
  const before = await bodies()
  assert.equal(before.length, 3)
  await db.exec(mig)
  const after = await bodies()
  assert.deepEqual(after.map(x => x.fn), before.map(x => x.fn))
  for (const f of after) {
    assert.match(f.d, /with_handoff/, f.fn)
    assert.match(f.acl, /service_role=X/)
    assert.doesNotMatch(f.acl, /anon=|authenticated=|[{,]=X/)
  }
  await db.exec(mig)
  assert.deepEqual(await bodies(), after)
  await db.exec(down)
  assert.deepEqual(await bodies(), before)
  await db.exec(fs.readFileSync(new URL('../rollback/20261228683200_partner_op_pending_again_down.sql', import.meta.url), 'utf8'))
  assert.ok((await send('handover')).id)
  assert.equal((await take()).length, 1)
})
