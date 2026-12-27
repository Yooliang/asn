import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, sha } from './_relay_entry.mjs'
import { WEB_BACKEND_COMMANDS } from '../../app/ui/lib/web/web-commands.mjs'
import { makeMobileLaunchApi, makeMobileOpsApi } from '../../app/ui/lib/core/tauri.mjs'
import { launchErrorText, launchProgressView } from '../../app/ui/lib/mobile/mobile-launch.mjs'
import { runPartnerOp } from '../../app/ui/lib/partner/partner-ops-ui.mjs'

const MIG = '20261227560000_launch_and_op_again.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001', T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const PID = 'p_0123456789abcdef0123', PID2 = 'p_0123456789abcdef9999'
const KEY = '0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10'
const LAUNCHER = JSON.stringify({ profiles: [{ id: 'claude', label: 'Claude', engine: 'claude' }], cwd_allow: ['C:/x'], max_per_hour: 20 })
const WANT = { node: 'pc1', profile: 'claude', name: '小助手', cwd: 'C:/x', first_message: '幫我看信' }
const GONE = '那台電腦兩分鐘內沒有回應，可能沒開機，或 ASN 沒有開著'
const friend = { id: 'x', node: 'pc1', agent: '阿德', nick: '阿德', engine: 'claude', partnerId: PID, status: 'online', device: '工作機' }

closeAtEnd()

async function boot(extra = '', files = () => true) {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().filter(files).map(f => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, launcher) values
      ('phone1', '手機', '${sha('k-phone1')}', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機', null),
      ('pc1', '工作機', '${sha('k-pc1')}', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '電腦', '${LAUNCHER}'),
      ('phone2', '別人的手機', '${sha('k-phone2')}', 'bell-p2', 'member', '${T2}', '${U2}', 'active', '手機', null),
      ('pc2', '別人的電腦', '${sha('k-pc2')}', 'bell-w2', 'member', '${T2}', '${U2}', 'active', '電腦', '${LAUNCHER}');
    insert into relay.asn_presence(node, window_name, version, status) values ('pc1', '工作機-ASN', '0.4.20', 'online');
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values
      ('${PID}', '${T1}', 'pc1', '阿德', '33333333-3333-4333-8333-333333333333', 'claude'),
      ('${PID2}', '${T2}', 'pc2', '阿德', '44444444-4444-4444-8444-444444444444', 'claude');
    insert into relay.roster(node, name, engine, partner_id) values ('pc1', '阿德', 'claude', '${PID}'), ('pc2', '阿德', 'claude', '${PID2}');
    ${extra}`]))
  const w = await relayWorld(db)
  const net = { lost: 0 }
  const phone = async (cmd, args) => {
    const { action, body } = WEB_BACKEND_COMMANDS[cmd]
    const r = await w.call(action, { as: 'k-phone1', user: U1, body: body(args) })
    if (net.lost > 0) { net.lost--; throw new Error(`${action} 連線失敗：Failed to fetch`) }
    if (r.status >= 400) throw new Error(`${action} HTTP ${r.status} ${r.body.error}`)
    return r.body
  }
  const rows = async sql => (await db.query(sql)).rows
  const pc = async (action, body) => (await w.call(action, { as: 'k-pc1', body })).body
  const later = secs => db.exec(`update relay.launches set created_at = created_at - interval '${secs} seconds';
    update relay.partner_ops set created_at = created_at - interval '${secs} seconds'`)
  return { db, w, net, rows, pc, later, launch: makeMobileLaunchApi(phone), ops: makeMobileOpsApi(phone) }
}
const launches = s => s.rows('select name, status, first_message from relay.launches order by created_at')
const raw = (s, body, { as = 'k-phone1', user = U1, action = 'launch' } = {}) => s.w.call(action, { as, user, body }).then(r => [r.status, r.body])
const lost = p => assert.rejects(p, /Failed to fetch/)
const run = (s, op, input = {}, onSleep = async () => {}) => runPartnerOp(s.ops, friend, op, input, { sleep: onSleep })

test('#8491 開夥伴的回應斷掉再按：回原本那一筆、接著顯示進度，只開一位，第一句話只送一次', { skip }, async () => {
  const s = await boot()
  s.net.lost = 1
  await lost(s.launch.launch(WANT))
  const [took] = (await s.pc('launch_pending')).launches
  const again = await s.launch.launch(WANT)
  assert.deepEqual([again.id, again.partner_id], [took.id, took.partner_id])
  assert.equal(launchProgressView((await s.launch.launchers([again.id])).launches[0], false).text, '那台設備正在啟動…')
  assert.deepEqual((await s.pc('launch_pending')).launches, [])
  assert.deepEqual(await launches(s), [{ name: '小助手', status: 'taken', first_message: '幫我看信' }])
})

test('#8491 連斷三次再按也只有一筆；內容改了（名字、第一句話、資料夾）就是另一次', { skip }, async () => {
  const s = await boot(`update relay.nodes set launcher = jsonb_set(launcher, '{cwd_allow}', '["C:/x","C:/y"]') where id = 'pc1';`)
  s.net.lost = 3
  for (let i = 0; i < 3; i++) await lost(s.launch.launch(WANT))
  await s.launch.launch(WANT)
  assert.equal((await launches(s)).length, 1)
  for (const change of [{ first_message: '改一句' }, { cwd: 'C:/y' }]) {
    const e = await s.launch.launch({ ...WANT, ...change }).catch(x => x)
    assert.equal(launchErrorText(e), '這台電腦已經有同名的夥伴，換個名字')
  }
  await s.launch.launch({ ...WANT, name: '小助手-2' })
  assert.equal((await launches(s)).length, 2)
})

test('#8491 已經收到回應的，再按同樣內容是新的一次：同名照舊擋', { skip }, async () => {
  const s = await boot()
  await s.launch.launch(WANT)
  await assert.rejects(s.launch.launch(WANT), /name_taken/)
})

test('#8491 那台兩分鐘沒反應：說白話原因，馬上可以再試；舊的那筆之後不會再被取走', { skip }, async () => {
  const s = await boot()
  const first = await s.launch.launch(WANT)
  await s.later(119)
  await assert.rejects(s.launch.launch(WANT), /name_taken/)
  await s.later(1)
  const row = (await s.launch.launchers([first.id])).launches[0]
  assert.equal(launchProgressView(row, false).text, `沒有啟動成功：${GONE}`)
  const second = await s.launch.launch(WANT)
  assert.notEqual(second.id, first.id)
  assert.deepEqual((await s.pc('launch_pending')).launches.map(l => l.id), [second.id])
  assert.deepEqual((await launches(s)).map(l => l.status), ['failed', 'taken'])
  assert.equal((await s.rows(`select detail from relay.launches where status = 'failed'`))[0].detail, GONE)
})

test('#8491 那台先醒來取件：過了兩分鐘的不給，寫成同一句白話', { skip }, async () => {
  const s = await boot()
  const { id } = await s.launch.launch(WANT)
  await s.later(120)
  assert.deepEqual((await s.pc('launch_pending')).launches, [])
  assert.deepEqual((await s.launch.launchers([id])).launches.map(l => [l.status, l.detail]), [['failed', GONE]])
})

test('#8491 回應斷掉、那台又一直沒取走，過兩分鐘再按：真的再送一次，不是拿舊的失敗回來', { skip }, async () => {
  const s = await boot()
  s.net.lost = 2
  await lost(s.launch.launch(WANT))
  const close = { node: 'pc1', op: 'close', partner_id: PID }
  await lost(s.ops.partnerOp(close))
  await s.later(120)
  await s.launch.launch(WANT)
  assert.deepEqual((await launches(s)).map(l => l.status), ['failed', 'pending'])
  await s.ops.partnerOp(close)
  assert.deepEqual((await s.rows('select status from relay.partner_ops order by created_at')).map(o => o.status), ['failed', 'pending'])
})

test('#8491 那台取走後做失敗、回應又斷掉過：再按看得到原本的失敗原因', { skip }, async () => {
  const s = await boot()
  s.net.lost = 1
  await lost(s.launch.launch(WANT))
  const [took] = (await s.pc('launch_pending')).launches
  await s.pc('launch_result', { id: took.id, status: 'failed', detail: '資料夾不見了' })
  const again = await s.launch.launch(WANT)
  assert.equal(launchProgressView((await s.launch.launchers([again.id])).launches[0], false).text, '沒有啟動成功：資料夾不見了')
  assert.notEqual((await s.launch.launch(WANT)).id, took.id)
})

test('#8491 換班、關閉視窗、喚醒、切換模型的回應斷掉再按：接回原本那次，一路看到完成，只做一次', { skip }, async () => {
  for (const [op, input] of [['handover', { note: '接著做' }], ['close', {}], ['model', { model: 'opus' }], ['resume', {}]]) {
    const s = await boot(op === 'resume' ? `delete from relay.roster where node = 'pc1';` : '')
    s.net.lost = 1
    const cut = await run(s, op, input)
    assert.equal(cut.text, '沒有成功：連不上 ASN，請檢查網路', op)
    const [took] = (await s.pc('partner_op_pending')).ops
    let n = 0
    const v = await run(s, op, input, async () => { if (++n === 2) await s.pc('partner_op_result', { id: took.id, status: 'ok' }) })
    assert.equal(v.phase, 'done', `${op} ${v.text}`)
    assert.equal((await s.rows('select 1 from relay.partner_ops')).length, 1, op)
    assert.deepEqual((await s.pc('partner_op_pending')).ops, [])
  }
})

test('#8491 視窗操作兩分鐘沒人取走：馬上可以再按，舊的那筆不會再被取走；取走了還在做的照舊說進行中', { skip }, async () => {
  const s = await boot()
  const close = { node: 'pc1', op: 'close', partner_id: PID }
  await s.ops.partnerOp(close)
  await assert.rejects(s.ops.partnerOp(close), /busy/)
  await s.later(120)
  const { id } = await s.ops.partnerOp(close)
  assert.deepEqual((await s.pc('partner_op_pending')).ops.map(o => o.id), [id])
  await s.later(120)
  await assert.rejects(s.ops.partnerOp(close), /busy/)
})

test('#8491 改名兩分鐘沒人取走：新名字馬上可以再用', { skip }, async () => {
  const s = await boot(`insert into relay.roster(node, name, engine) values ('pc1', '阿文', 'claude');`)
  const rename = name => raw(s, { node: 'pc1', op: 'rename', name, new_name: '小新' }, { action: 'partner_op' })
  assert.equal((await rename('阿德'))[0], 200)
  assert.equal((await rename('阿文'))[1].error, 'name_taken')
  await s.later(120)
  assert.equal((await rename('阿文'))[0], 200)
})

test('#8491 編號是別人的：當成沒有這個編號，各開各的，看不到對方那筆', { skip }, async () => {
  const s = await boot()
  const [, mine] = await raw(s, { ...WANT, client_id: KEY })
  const other = { as: 'k-phone2', user: U2 }
  assert.deepEqual(await raw(s, { ...WANT, client_id: KEY }, other), [404, { error: 'not_found', detail: '找不到這台電腦（或這筆紀錄）' }])
  const [status, theirs] = await raw(s, { ...WANT, node: 'pc2', client_id: KEY }, other)
  assert.equal(status, 200)
  assert.notEqual(theirs.id, mine.id)
  const op = { action: 'partner_op' }
  const [, myOp] = await raw(s, { node: 'pc1', op: 'close', partner_id: PID, client_id: KEY }, op)
  assert.equal((await raw(s, { node: 'pc1', op: 'close', partner_id: PID, client_id: KEY }, { ...op, ...other }))[1].error, 'not_found')
  const [, theirOp] = await raw(s, { node: 'pc2', op: 'close', partner_id: PID2, client_id: KEY }, { ...op, ...other })
  assert.ok(theirOp.id && theirOp.id !== myOp.id)
})

test('#8491 別人拿這台電腦的代號來按：不會把這台還在等的那筆改成失敗', { skip }, async () => {
  const s = await boot()
  await raw(s, WANT)
  await raw(s, { node: 'pc1', op: 'close', partner_id: PID }, { action: 'partner_op' })
  await s.later(150)
  await raw(s, WANT, { as: 'k-phone2', user: U2 })
  await raw(s, { node: 'pc1', op: 'close', partner_id: PID }, { action: 'partner_op', as: 'k-phone2', user: U2 })
  assert.deepEqual((await s.rows('select status from relay.launches union all select status from relay.partner_ops')).map(r => r.status), ['pending', 'pending'])
})

test('#8491 同一個編號拿去開在別台、做別的動作：退回，不會悄悄回原本那筆', { skip }, async () => {
  const s = await boot(`update relay.nodes set launcher = '${LAUNCHER}' where id = 'phone1';`)
  await raw(s, { ...WANT, client_id: KEY })
  assert.equal((await raw(s, { ...WANT, node: 'phone1', client_id: KEY }))[1].error, 'bad_request')
  const op = { action: 'partner_op' }
  await raw(s, { node: 'pc1', op: 'close', partner_id: PID, client_id: KEY }, op)
  assert.equal((await raw(s, { node: 'pc1', op: 'handover', partner_id: PID, client_id: KEY }, op))[1].error, 'bad_request')
})

test('#8491 舊版畫面沒帶編號、或編號格式不對：跟以前一樣開得起來，重按照舊說同名', { skip }, async () => {
  for (const extra of [{}, { client_id: 'x' }, { client_id: 5 }]) {
    const s = await boot()
    assert.equal((await raw(s, { ...WANT, ...extra }))[0], 200)
    assert.equal((await raw(s, { ...WANT, ...extra }))[1].error, 'name_taken')
    assert.equal((await s.rows('select client_id from relay.launches'))[0].client_id, null)
  }
})

test('#8491 兩次同編號同時到：後到的那次拿到先到的那筆，不出錯', { skip }, async () => {
  const s = await boot(`
    create function relay.t_first() returns trigger language plpgsql as $f$ begin
      if pg_trigger_depth() = 1 then
        if tg_table_name = 'launches' then insert into relay.launches select (jsonb_populate_record(new, jsonb_build_object('id', '${T1}'))).*;
        else insert into relay.partner_ops select (jsonb_populate_record(new, jsonb_build_object('id', '${T1}'))).*; end if;
        if tg_table_name = 'launches' then new.partner_id := null; end if;
      end if;
      return new; end $f$;
    create trigger t1 before insert on relay.launches for each row execute function relay.t_first();
    create trigger t2 before insert on relay.partner_ops for each row execute function relay.t_first();`)
  assert.equal((await raw(s, { ...WANT, client_id: KEY }))[1].id, T1)
  assert.equal((await raw(s, { node: 'pc1', op: 'close', partner_id: PID, client_id: KEY }, { action: 'partner_op' }))[1].id, T1)
})

test('#8491 資料庫還沒更新時，帶了編號照樣開得起來、管得到視窗', { skip }, async () => {
  const s = await boot('', f => f < MIG)
  assert.ok((await s.launch.launch(WANT)).id)
  assert.ok((await s.ops.partnerOp({ node: 'pc1', op: 'close', partner_id: PID })).id)
})

const DEFS = `select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f, regexp_replace(pg_get_functiondef(p.oid), '\\s*--[^\\n]*', '', 'g') def, p.proacl::text acl
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('asn_relay_launch','asn_relay_partner_op','asn_relay_launch_pending','asn_relay_launchers') order by 1`

test('#8491 還原：函式、欄位、索引都跟套用前一樣；新函式只有後台能執行', { skip }, async () => {
  const before = await boot('', f => f < MIG)
  const s = await boot('', f => f <= MIG)
  const acl = (await s.rows(DEFS)).map(r => r.acl)
  assert.equal(acl.length, 6)
  for (const a of acl) assert.doesNotMatch(a, /anon|authenticated|(^|[{,])=/)
  await s.db.exec(DOWN)
  assert.deepEqual(await s.rows(DEFS), await before.rows(DEFS))
  const shape = `select column_name n from information_schema.columns where table_schema = 'relay' and table_name in ('launches', 'partner_ops')
    union all select indexname from pg_indexes where schemaname = 'relay' and tablename in ('launches', 'partner_ops') order by 1`
  assert.deepEqual(await s.rows(shape), await before.rows(shape))
  assert.ok((await s.launch.launch(WANT)).id)
})
