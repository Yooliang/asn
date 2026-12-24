import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, read, files, skip, PC, U1, P, T1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261223663000_partner_op_model_id.sql'
const PREV = '20261208190000_node_online_rule.sql'
const SIG = 'public.asn_relay_partner_op(text, uuid, text, text, text, text, text, text, text)'
const V = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/model-id.json', import.meta.url), 'utf8'))
const PROVIDER_FORM = ['anthropic[claude-sonnet-5]', 'openai-codex[gpt-5.6-terra]', 'opus[1m]']
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const NARROW = "  if p_op = 'model' and (p_model is null or p_model !~ '^[A-Za-z0-9._\\[\\]-]{1,60}$') then"
const UNIFIED = "  if p_op = 'model' and not relay.valid_model_id(p_model) then"

const withoutComments = sql => sql.split('\n').flatMap(line => {
  const code = line.replace(/\s*--.*$/, '')
  return code === '' && line.trim() !== '' ? [] : [code]
}).join('\n')
const fnBlock = sql => {
  const start = sql.indexOf('create or replace function public.asn_relay_partner_op(')
  assert.ok(start >= 0)
  return sql.slice(start, sql.indexOf('$function$;', start) + '$function$;'.length)
}

test('#6630 靜態：版本號沒撞、排在這支函式的上一版之後；和上一版只差型號檢查那一行', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const earlier = files.filter(f => f < F && read(f).toLowerCase().includes('create or replace function public.asn_relay_partner_op('))
  assert.equal(earlier.at(-1), PREV)
  const before = withoutComments(fnBlock(read(PREV)))
  assert.equal(before.split(NARROW).length, 2)
  assert.equal(fnBlock(mig), before.replace(NARROW, () => UNIFIED))
})

test('#6630 靜態：回復檔的函式與套用前除舊註釋外逐字相同；權限照舊只給後台；型號字元集不另寫一份', () => {
  assert.equal(fnBlock(down), withoutComments(fnBlock(read(PREV))))
  assert.ok(!mig.includes('A-Za-z0-9._'))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.ok(sql.includes(`revoke all on function ${SIG} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`))
  }
})

async function world(include = f => f <= F) {
  const db = await boot(include)
  await db.exec(`
    update relay.nodes set launcher = '{"profiles":[{"id":"claude"}],"cwd_allow":["D:/w"]}'::jsonb where id = '${PC}';
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) values ('${P(1)}', '${T1}', '${PC}', '小悠', 'pi');
    insert into relay.roster(node, name, engine, seen_at) values ('${PC}', '小悠', 'pi', now());`)
  const switchModel = async model => {
    await db.exec('delete from relay.partner_ops')
    return one(db, "public.asn_relay_partner_op($1, $2, $3, $4, 'model', null, $5, null)", [PC, U1, PC, '小悠', model])
  }
  const pending = () => one(db, 'public.asn_relay_partner_op_pending($1)', [PC])
  return { db, switchModel, pending }
}
const definition = async db => {
  const [fn] = await rows(db, `select pg_get_functiondef('${SIG}'::regprocedure) def, proacl::text acl from pg_proc where oid = '${SIG}'::regprocedure`)
  return { def: withoutComments(fn.def), acl: fn.acl }
}
const modelCheck = async db => (await rows(db, `select pg_get_constraintdef(oid) def from pg_constraint
  where conrelid = 'relay.partner_ops'::regclass and pg_get_constraintdef(oid) like '%(model)%'`)).map(r => r.def)

test('#6630 實跑：共用向量 valid 都切得過去、電腦端原樣取走；invalid 與空值都回 bad_model、不寫入', { skip }, async () => {
  const { db, switchModel, pending } = await world()
  for (const model of [...V.valid, ...PROVIDER_FORM]) {
    const r = await switchModel(model)
    assert.ok(r.id, `${JSON.stringify(model)} → ${JSON.stringify(r)}`)
    assert.deepEqual((await pending()).map(o => [o.id, o.model]), [[r.id, model]], JSON.stringify(model))
  }
  for (const model of [...V.invalid, null]) {
    assert.deepEqual(await switchModel(model), { error: 'bad_model' }, JSON.stringify(model))
    assert.equal((await rows(db, 'select 1 from relay.partner_ops')).length, 0)
  }
})

test('#6630 實跑：沒套這張時 a:b、a@b、a+b、帶斜線與 100 字的型號都被擋', { skip }, async () => {
  const { switchModel } = await world(f => f < F)
  for (const model of ['a:b', 'a@b', 'a+b', 'anthropic/claude-sonnet-5-5', 'a'.repeat(100)]) {
    assert.ok(V.valid.includes(model), model)
    assert.deepEqual(await switchModel(model), { error: 'bad_model' }, model)
  }
  for (const model of PROVIDER_FORM) assert.ok((await switchModel(model)).id, model)
})

test('#6630 實跑：套用後再回復，函式、權限與套用前相同，欄位限制回到 60 字、不檢查舊資料', { skip }, async () => {
  const { db, switchModel } = await world(f => f < F)
  const before = await definition(db)
  const beforeCheck = await modelCheck(db)
  await db.exec(mig)
  assert.equal((await definition(db)).acl, before.acl)
  assert.deepEqual(await modelCheck(db), beforeCheck.map(d => d.replace('60', '100')))
  await db.exec(down)
  assert.deepEqual(await definition(db), before)
  assert.deepEqual(await modelCheck(db), beforeCheck.map(d => `${d} NOT VALID`))
  assert.deepEqual(await switchModel('a:b'), { error: 'bad_model' })
  assert.ok((await switchModel('opus[1m]')).id)
})

test('#6630 實跑：回復時已完成的長型號紀錄原樣留著；還沒做完的標成過期，之後那台電腦照常取得到待辦', { skip }, async () => {
  const { db, switchModel, pending } = await world()
  const long = 'a'.repeat(100)
  const { id } = await switchModel(long)
  await db.exec(`insert into relay.partner_ops(tenant_id, requested_by, node, name, op, model, status, done_at)
    values ('${T1}', '${PC}', '${PC}', '小悠', 'model', '${long}', 'ok', now())`)
  await db.exec(down)
  assert.deepEqual(await rows(db, 'select model, status, detail from relay.partner_ops order by status'), [
    { model: long, status: 'failed', detail: 'expired' },
    { model: long, status: 'ok', detail: null },
  ])
  await db.exec(`update relay.partner_ops set created_at = now() - interval '5 minutes' where id = '${id}'`).then(
    () => assert.fail('回復後長型號那一列不能再被改寫'),
    e => assert.match(e.message, /partner_ops_model_check/))
  const next = await one(db, "public.asn_relay_partner_op($1, $2, $3, $4, 'model', null, 'opus', null)", [PC, U1, PC, '小悠'])
  assert.deepEqual((await pending()).map(o => o.id), [next.id])
})
