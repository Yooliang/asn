import { P, PC, PC2, U1, boot, files, one, read, rows, skip } from './_partner_sync_boot.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const F = '20261230140000_partner_op_effort.sql'
const mig = read(F)
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PID = P(6995)
const ID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

test('#6995 靜態：版本號沒撞、都在交易裡；回復不刪欄、不刪資料', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  assert.doesNotMatch(down, /drop column|drop table|truncate|delete from|alter table/i)
})

async function rig(applied = true) {
  const db = await boot(f => f < F)
  await db.exec(`
    update relay.nodes set launcher = '{"profiles":[]}' where id = '${PC2}';
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) select '${PID}', tenant_id, id, '甲', 'claude' from relay.nodes where id = '${PC2}';
    insert into relay.roster(node, name, engine, seen_at) values ('${PC2}', '甲', 'claude', now());`)
  if (applied) await db.exec(mig)
  const bodies = () => rows(db, "select oid::regprocedure::text fn, pg_get_functiondef(oid) d, proacl::text acl from pg_proc where proname in ('asn_relay_partner_op', 'asn_relay_partner_op_pending') order by 1")
  const send = ({ op = 'model', model = null, ...rest } = {}) => {
    const args = { p_actor: PC, p_signed_user: U1, p_node: PC2, p_name: null, p_op: op, p_new_name: null, p_model: model, p_note: null, p_partner_id: PID, ...rest }
    const keys = Object.keys(args)
    return one(db, `public.asn_relay_partner_op(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map(k => args[k]))
  }
  const take = () => one(db, 'public.asn_relay_partner_op_pending($1)', [PC2])
  const takeAgain = async () => {
    await db.exec('select pg_sleep(0.002)')
    return one(db, 'public.asn_relay_partner_op_pending(p_node => $1, p_again => true)', [PC2])
  }
  const over = () => db.exec("update relay.partner_ops set status = 'ok', done_at = now()")
  return { db, bodies, send, take, takeAgain, over }
}

test('#6995 實跑：模型、思考強度可以一起或只帶一個，電腦取走時拿得到；沒收到再領一次也還在', { skip }, async () => {
  const { send, take, takeAgain, over } = await rig()
  for (const [o, want] of [
    [{ model: 'opus', p_effort: 'high' }, ['opus', 'high']],
    [{ p_effort: 'max' }, [null, 'max']],
    [{ model: 'opus' }, ['opus', null]],
    [{ model: 'openrouter/z-ai/glm-4.6', p_effort: 'minimal' }, ['openrouter/z-ai/glm-4.6', 'minimal']],
  ]) {
    assert.ok((await send(o)).id)
    assert.deepEqual((await take()).map(x => [x.model, x.effort]), [want])
    await over()
    assert.ok((await send(o)).id)
    const seen = [...await takeAgain(), ...await takeAgain()]
    assert.deepEqual(seen.map(x => [x.again, x.model, x.effort]), [[false, ...want], [true, ...want]])
    await over()
  }
})

test('#6995 實跑：格式不對、兩個都沒帶都擋下，不寫操作；別的動作帶了也不存', { skip }, async () => {
  const { db, send, take, over } = await rig()
  for (const bad of ['x'.repeat(17), 'HIGH', '', ' high', 'a;b']) assert.deepEqual(await send({ model: 'opus', p_effort: bad }), { error: 'bad_effort' }, `「${bad}」`)
  assert.deepEqual(await send(), { error: 'bad_model' })
  assert.deepEqual(await send({ model: 'bad model', p_effort: 'high' }), { error: 'bad_model' })
  assert.equal(await one(db, '(select count(*)::int from relay.partner_ops)'), 0)
  for (const o of [{ op: 'close' }, { op: 'handover', model: 'with_handoff' }]) {
    assert.ok((await send({ ...o, p_effort: 'high' })).id, o.op)
    const [got] = await take()
    assert.deepEqual([got.effort, got.with_handoff], [null, o.op === 'handover'], o.op)
    await over()
  }
  await assert.rejects(db.query("update relay.partner_ops set effort = 'a b'"), /check constraint/)
})

test('#6995 #8491 實跑：同一次按下重送只算一筆，思考強度是第一次那個', { skip }, async () => {
  const { send, take } = await rig()
  const first = await send({ model: 'opus', p_effort: 'high', p_client_id: ID(1) })
  assert.ok(first.id)
  assert.equal((await send({ model: 'opus', p_effort: 'high', p_client_id: ID(1) })).id, first.id)
  assert.deepEqual((await take()).map(x => x.effort), ['high'])
})

test('#6995 實跑：還沒更新的後台函式不送思考強度，回應跟套用前一樣', { skip }, async () => {
  const run = async applied => {
    const { db, send, take, over } = await rig(applied)
    const out = []
    for (const o of [{ model: 'opus' }, { model: 'opus' }, {}, { op: 'close' }, { model: 'opus', p_client_id: ID(2) }, { op: 'handover', model: 'with_handoff' }]) {
      const r = await send(o)
      out.push(r.id ? { ...r, id: 'ID' } : r, (await take()).map(({ id: _i, created_at: _c, effort: _e, ...rest }) => rest))
      await over()
    }
    assert.ok(await one(db, '(select count(*)::int from relay.partner_ops)') >= 4, '比對的內容真的有成功的操作')
    return out
  }
  assert.deepEqual(await run(true), await run(false))
})

test('#6995 實跑：三支函式都換到、只有後台能呼叫；重跑不變；回復檔換得回原樣、欄位留著，再套一次又能用', { skip }, async () => {
  const { db, bodies, send, over } = await rig(false)
  const before = await bodies()
  assert.equal(before.length, 3)
  await db.exec(mig)
  const after = await bodies()
  assert.equal(after.length, 3)
  for (const f of after) {
    assert.match(f.d, /effort/, f.fn)
    assert.match(f.acl, /service_role=X/)
    assert.doesNotMatch(f.acl, /anon=|authenticated=|[{,]=X/)
  }
  await db.exec(mig)
  assert.deepEqual(await bodies(), after)
  assert.ok((await send({ p_effort: 'high' })).id)
  await db.exec(down)
  assert.deepEqual(await bodies(), before)
  await db.exec(down)
  assert.deepEqual(await send(), { error: 'bad_model' })
  assert.equal(await one(db, '(select effort from relay.partner_ops)'), 'high')
  await over()
  await db.exec(mig)
  assert.ok((await send({ p_effort: 'low' })).id)
})
