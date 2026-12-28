import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261228726000_view_ctl_knock.sql'
const FN = 'public.asn_relay_term_view_report'
const PREV = '20261107110000_term_views.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--\s.*$/, '')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim()
const body = (sql, qname) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${qname}(`)
  assert.ok(s >= 0, qname)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 10) + 11)
}

const KNOCK = "|| case when r.status is distinct from v_was and (r.status in ('paused', 'ended') or v_was = 'paused') then coalesce(( select jsonb_build_object('view_topics', jsonb_build_array(n.bell_topic)) from relay.nodes n where n.id = r.to_node and n.status = 'active' and n.bell_topic is not null), '{}'::jsonb) else '{}'::jsonb end;"
const ADDED = [
  ['declare r relay.term_views%rowtype; begin', 'declare r relay.term_views%rowtype; v_was text; begin'],
  ["return jsonb_build_object('error', 'not_found'); end if; if r.status", "return jsonb_build_object('error', 'not_found'); end if; v_was := r.status; if r.status"],
  ["'expires_s', extract(epoch from r.expires_at)::bigint); end;", `'expires_s', extract(epoch from r.expires_at)::bigint) ${KNOCK} end;`],
]

test('#8726 靜態：版本號沒撞；回報函式從最新一版複製，只多了記原狀態與帶門鈴代號；回復檔逐字換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${FN}(`)).at(-1), PREV)
  let want = squash(body(readMigration(PREV), FN))
  for (const [a, b] of ADDED) {
    assert.equal(want.split(a).length, 2, `上一版找得到：${a}`)
    want = want.replace(a, b)
  }
  assert.equal(squash(body(mig, FN)), want)
  assert.equal(squash(body(down, FN)), squash(body(readMigration(PREV), FN)))
})

test('#8726 靜態：交易內；不刪資料、可自動套用；只給 service_role', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
    assert.ok(sql.includes(`revoke all on function ${FN}(text, uuid, uuid, text) from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${FN}(text, uuid, uuid, text) to service_role;`))
  }
  assert.deepEqual(destructiveParts(mig), [])
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const V = n => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`
const KEY = c => c.repeat(43)
const DPUB = 'd'.repeat(43), DSIG = 'e'.repeat(342), TPUB = 't'.repeat(43), TSIG = 's'.repeat(86)
const NOW = f => f <= F
const OLD = f => f < F

async function boot(include = NOW) {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...files.filter(include).map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc9', '家用機', 'k9', 'bell-pc9', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc2', '別人的電腦', 'k2', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');
    insert into relay.device_keys(node, tenant_id, sign_pub, platform, signed_by) values
      ('pc1', '${T1}', '${KEY('P')}', 'desktop', '${U1}'), ('pc9', '${T1}', '${KEY('Q')}', 'desktop', '${U1}'), ('pc2', '${T2}', '${KEY('Z')}', 'desktop', '${U2}');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const set = (sql, args) => db.query(sql, args)
  const start = (id, from = 'pc9', to = 'pc1', u = U1) => one(`public.asn_relay_term_view_start(p_actor => $1, p_signed_user => $2::uuid, p_id => $3::uuid, p_to_node => $4, p_window_name => '小乙', p_d_eph_pub => $5, p_d_sig => $6, p_expires_at => $7::timestamptz)`,
    [from, u, id, to, DPUB, DSIG, new Date(Date.now() + 9 * 60_000).toISOString()])
  const accept = id => set(`update relay.term_views set status = 'accepted', t_eph_pub = $2, t_sig = $3 where id = $1`, [id, TPUB, TSIG])
  const report = (id, state, from = 'pc9', u = U1) => one(`public.asn_relay_term_view_report($1, $2::uuid, $3::uuid, $4)`, [from, u, id, state])
  const active = async node => (await one(`public.asn_relay_term_view_pending($1)`, [node])).active
  return { db, one, set, start, accept, report, active }
}

async function viewing(b, n = 1) {
  assert.ok((await b.start(V(n))).topic)
  await b.accept(V(n))
  return V(n)
}

const knockOf = r => r?.view_topics ?? null

test('#8726 驗收一：暫停、繼續、結束，回報的回應帶被看那台的門鈴代號；被看的那台查得到新狀態；對照舊程式不帶', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    const id = await viewing(b)
    const steps = []
    for (const state of [null, 'watching', 'watching', 'paused', 'paused', null, 'watching', 'ended', 'ended']) {
      const r = await b.report(id, state)
      steps.push([state, r.status, knockOf(r)])
      if (state === 'paused' && r.status === 'paused') assert.deepEqual((await b.active('pc1')).map(a => a.status), ['paused'], '被看的那台查到暫停')
    }
    assert.deepEqual(await b.active('pc1'), [], '結束後被看的那台查不到這筆')
    return steps
  }
  assert.deepEqual(await run(NOW), [
    [null, 'accepted', null],
    ['watching', 'watching', null],
    ['watching', 'watching', null],
    ['paused', 'paused', ['bell-pc1']],
    ['paused', 'paused', null],
    [null, 'paused', null],
    ['watching', 'watching', ['bell-pc1']],
    ['ended', 'ended', ['bell-pc1']],
    ['ended', 'ended', null],
  ])
  assert.deepEqual((await run(OLD)).map(s => s[2]), Array(9).fill(null), '舊程式：都不帶')
})

test('#8726 驗收一：剛接受就暫停、還沒接受就結束也敲；回應原本的欄位不變', { skip }, async () => {
  const b = await boot()
  const id = await viewing(b, 1)
  const paused = await b.report(id, 'paused')
  assert.deepEqual(Object.keys(paused).sort(), ['end_reason', 'expires_s', 'status', 't_eph_pub', 't_sig', 'view_topics'])
  assert.deepEqual(knockOf(paused), ['bell-pc1'])
  assert.ok((await b.start(V(2), 'pc9', 'pc1')).topic)
  const ended = await b.report(V(2), 'ended')
  assert.deepEqual([ended.status, ended.end_reason, knockOf(ended)], ['ended', 'viewer_ended', ['bell-pc1']])
  const plain = await b.report(id, null)
  assert.deepEqual(Object.keys(plain).sort(), ['end_reason', 'expires_s', 'status', 't_eph_pub', 't_sig'], '沒改狀態的回應跟原本一樣')
})

test('#8726 驗收一：被看那台已撤銷、這筆已到期或已被被看那台結束、不是自己的觀看，都不帶門鈴代號', { skip }, async () => {
  const b = await boot()
  const id = await viewing(b, 1)
  await b.set(`update relay.nodes set status = 'revoked' where id = 'pc1'`)
  const r = await b.report(id, 'paused')
  assert.deepEqual([r.status, knockOf(r)], ['paused', null])
  await b.set(`update relay.nodes set status = 'active' where id = 'pc1'`)
  const late = await viewing(b, 2)
  await b.set(`update relay.term_views set expires_at = now() - interval '1 second' where id = $1`, [late])
  const e = await b.report(late, 'ended')
  assert.deepEqual([e.status, e.end_reason, knockOf(e)], ['ended', 'expired', null])
  const gone = await viewing(b, 3)
  assert.deepEqual(await b.one(`public.asn_relay_term_view_stop('pc1', $1::uuid, 'target_ended')`, [gone]), { ok: true })
  assert.equal(knockOf(await b.report(gone, 'ended')), null)
  const mine = await viewing(b, 4)
  assert.deepEqual(await b.report(mine, 'paused', 'pc2', U2), { error: 'not_found' })
  assert.deepEqual(await b.report(mine, 'paused', 'pc1'), { error: 'not_found' })
})

test('#8726 回復檔：套上之後回報函式跟這張之前一樣', { skip }, async () => {
  const def = async db => (await db.query(`select pg_get_functiondef('${FN}(text, uuid, uuid, text)'::regprocedure) d, (select proacl::text from pg_proc where oid = '${FN}(text, uuid, uuid, text)'::regprocedure) acl`)).rows[0]
  const before = await boot(OLD)
  const after = await boot(NOW)
  assert.notDeepEqual(await def(after.db), await def(before.db))
  await after.db.exec(runnable(down))
  assert.deepEqual(await def(after.db), await def(before.db))
})
