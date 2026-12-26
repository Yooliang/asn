import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, read, files, skip, PC, U1, P, T1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261226496000_partner_op_pi_model.sql'
const FN = 'asn_relay_partner_op'
const IDS = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/model-id.json', import.meta.url), 'utf8'))
const SPEC = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/pi-model-spec.json', import.meta.url), 'utf8'))
const WIRES = SPEC.accept.map(a => a.wire)
const ROUTER = 'openrouter[anthropic/claude-sonnet-5]'
const NARROW = "p_model !~ '^[A-Za-z0-9._\\[\\]-]{1,60}$'"
const UNIFIED = 'p_model is not null and not relay.valid_model_id(p_model)'
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

async function world(include = f => f <= F) {
  const db = await boot(include)
  await db.exec(`
    update relay.nodes set launcher = '{"profiles":[{"id":"claude"}],"cwd_allow":["D:/w"]}'::jsonb where id = '${PC}';
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) values ('${P(1)}', '${T1}', '${PC}', '小悠', 'pi');
    insert into relay.roster(node, name, engine, seen_at) values ('${PC}', '小悠', 'pi', now());`)
  const switchTo = async model => {
    await db.exec('delete from relay.partner_ops')
    return one(db, `public.${FN}($1, $2, $3, $4, 'model', null, $5, null)`, [PC, U1, PC, '小悠', model])
  }
  const pending = () => one(db, 'public.asn_relay_partner_op_pending($1)', [PC])
  return { db, switchTo, pending }
}
const definitions = db => rows(db, `select pg_get_functiondef(p.oid) def, proacl::text acl from pg_proc p where proname = '${FN}'`)
const modelLimit = async db => (await rows(db, `select pg_get_constraintdef(oid) def from pg_constraint
  where conrelid = 'relay.partner_ops'::regclass and conname = 'partner_ops_model_check'`)).map(r => r.def)

test('#6635 時間戳沒撞', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
})

test('#6635 實跑：帶斜線、冒號、小老鼠的型號都送得到那台電腦，一個字都沒變；不合法的照擋、不寫入', { skip }, async () => {
  const { db, switchTo, pending } = await world()
  for (const model of [...IDS.valid, ...WIRES]) {
    const r = await switchTo(model)
    assert.ok(r.id, `${JSON.stringify(model)} → ${JSON.stringify(r)}`)
    assert.deepEqual((await pending()).map(o => [o.id, o.model]), [[r.id, model]])
  }
  for (const model of [...IDS.invalid, null]) {
    assert.deepEqual(await switchTo(model), { error: 'bad_model' }, JSON.stringify(model))
    assert.equal((await rows(db, 'select 1 from relay.partner_ops')).length, 0)
  }
})

test('#6635 實跑：沒套這張以前，OpenRouter 的兩層斜線型號被擋', { skip }, async () => {
  const { switchTo } = await world(f => f < F)
  assert.deepEqual(await switchTo(ROUTER), { error: 'bad_model' })
  assert.ok((await switchTo('anthropic[claude-sonnet-5]')).id)
})

test('#6635 實跑：函式只改型號檢查那一句，權限不變；回復後跟套用前一模一樣', { skip }, async () => {
  const { db, switchTo } = await world(f => f < F)
  const [before, limit] = [await definitions(db), await modelLimit(db)]
  await db.exec(mig)
  assert.deepEqual(await definitions(db), before.map(f => ({ ...f, def: f.def.replace(NARROW, () => UNIFIED) })))
  assert.deepEqual(await modelLimit(db), limit.map(d => d.replace('60', '100')))
  await db.exec(down)
  assert.deepEqual(await definitions(db), before)
  assert.deepEqual(await modelLimit(db), limit.map(d => `${d} NOT VALID`))
  assert.deepEqual(await switchTo(ROUTER), { error: 'bad_model' })
})

test('#6635 實跑：函式之後多了思考強度參數也套得上，只換思考強度、不帶型號的照收', { skip }, async () => {
  const { db } = await world(f => f < F)
  const [{ def }] = await definitions(db)
  if (!def.includes('p_effort')) {
    const wider = def
      .replace('p_partner_id text DEFAULT NULL::text)', 'p_partner_id text DEFAULT NULL::text, p_effort text DEFAULT NULL::text)')
      .replace(`p_model is null or ${NARROW}`, () => `p_model is null and p_effort is null or ${NARROW}`)
    assert.equal(wider.length - def.length, ', p_effort text DEFAULT NULL::text and p_effort is null'.length)
    await db.exec(`drop function public.${FN}(text, uuid, text, text, text, text, text, text, text)`)
    await db.exec(wider)
  }
  await db.exec(mig)
  const ask = async (model, effort) => {
    await db.exec('delete from relay.partner_ops')
    return one(db, `public.${FN}($1, $2, $3, $4, 'model', null, $5, null, null, $6)`, [PC, U1, PC, '小悠', model, effort])
  }
  assert.ok((await ask(null, 'high')).id)
  assert.ok((await ask(ROUTER, 'high')).id)
  assert.deepEqual(await ask(null, null), { error: 'bad_model' })
  assert.deepEqual(await ask('a b', 'high'), { error: 'bad_model' })
})

test('#6635 實跑：找不到要改的那一句就整張不套，不會悄悄沒改到', { skip }, async () => {
  const { db } = await world()
  await assert.rejects(db.exec(mig), /model check not found/)
  await db.exec('rollback')
  assert.match((await modelLimit(db))[0], /100/)
})

test('#6635 實跑：回復時還沒做完的長型號標成過期，那台電腦照常取得到之後的待辦；已完成的不動', { skip }, async () => {
  const { db, switchTo, pending } = await world()
  const long = SPEC.accept.map(a => a.wire).find(w => w.length === 100)
  await switchTo(long)
  await db.exec(`insert into relay.partner_ops(tenant_id, requested_by, node, name, op, model, status, done_at)
    values ('${T1}', '${PC}', '${PC}', '小悠', 'model', '${long}', 'ok', now())`)
  await db.exec(down)
  assert.deepEqual(await rows(db, 'select status, detail from relay.partner_ops order by status'), [{ status: 'failed', detail: 'expired' }, { status: 'ok', detail: null }])
  const next = await one(db, `public.${FN}($1, $2, $3, $4, 'model', null, 'opus', null)`, [PC, U1, PC, '小悠'])
  assert.deepEqual((await pending()).map(o => o.id), [next.id])
})
