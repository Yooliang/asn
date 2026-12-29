import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { handleResumeMarks, MARK_KINDS } from '../functions/_shared/resume_marks.ts'
import { signedRpc } from '../functions/_shared/groups.ts'
import { writePresence } from '../functions/_shared/asn_presence.ts'

closeAtEnd()
const F = '20261229833000_resume_marks.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const FNS = ['public.asn_relay_resume_waiting(text, uuid)', 'public.asn_relay_roster_keep(text, jsonb)']

test('#8822 靜態：只新增兩支函式、只開給 service_role、不被判成要人工的 migration；回復檔拿掉這兩支', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  assert.deepEqual([...mig.matchAll(/create or replace function ([a-z_.]+)\(/g)].map(m => m[1]), FNS.map(f => f.split('(')[0]))
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)|alter table|create table|--|\/\*/)
  assert.deepEqual(destructiveParts(mig), [])
  for (const f of FNS) {
    assert.ok(mig.includes(`revoke all on function ${f} from public, anon, authenticated;`), f)
    assert.ok(mig.includes(`grant execute on function ${f} to service_role;`), f)
    assert.ok(down.includes(`drop function if exists ${f};`), f)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4', Q3 = 'oth5d6'
const KEY = 'A'.repeat(43)

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, can_roster, last_seen_at) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機', false, now()),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機', true, now()),
      ('${Q2}', '小美的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機', false, now()),
      ('${Q3}', '小美的電腦', 'k4', 'bell-q3', 'member', '${T2}', '${U2}', 'active', '電腦', true, now());`)
  const q = async (text, args = []) => (await db.query(text, args)).rows
  const call = async (fn, args) => {
    const keys = Object.keys(args)
    return (await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => (args[k] && typeof args[k] === 'object' && !Array.isArray(args[k])) || ['p_agents', 'p_names', 'p_accounts'].includes(k) ? JSON.stringify(args[k]) : args[k])))[0].r
  }
  const rpc = async (fn, args) => {
    try { return { data: await call(fn, args), error: null } } catch (e) { return { data: null, error: { message: String(e.message) } } }
  }
  const roster = (node, agents) => call('asn_relay_roster', { p_node: node, p_agents: agents })
  await roster(W1, [{ name: '小文', engine: 'claude', status: 'idle' }])
  await roster(Q3, [{ name: '別家的', engine: 'claude', status: 'idle' }])
  const resume = (node, params, { signed = U1, tenant = T1 } = {}) => {
    const room = { rpc: signed ? signedRpc(rpc, signed) : rpc, ring: async () => {}, rosterHas: async () => true }
    const report = async body => {
      const r = await writePresence(rpc, node, body, false)
      return { status: r.error ? 500 : 200, body: r.data ?? { error: 'internal' } }
    }
    return handleResumeMarks({ rpc, room, signed, signState: signed ? 'valid' : 'absent', web: false, report }, { id: node, tenant_id: tenant }, params)
  }
  const ago = (table, col, where, gap) => db.query(`update relay.${table} set ${col} = now() - interval '${gap}' where ${where}`)
  return { db, q, call, rpc, roster, resume, ago }
}

const PREFS = rev => ({ order: ['wrk9b2'], shown: [], removed: [], rev })
const PINS = rev => ({ pins: [{ id: 'room:g1', at: 1 }], unpinned: [], rev })
const PROJECTS = rev => ({ projects: [{ id: 'proj00001', name: '新專案', born: 1, at: 1 }], removed: [], members: [], rev })
const accounts = (left_pct, minute = 0) => [{ vendor: 'claude', email: 'a@x.y', plan: 'max', current: true, windows: [{ name: 'weekly', left_pct, resets_at: '2099-01-01T00:00:00Z', read_at: `2026-12-29T00:0${minute}:00Z` }] }]
const report = async (w, pc, rows) => { const r = await w.call('asn_relay_acct_report', { p_node: pc, p_accounts: rows.map(({ windows: _, ...a }) => a) }); return r?.error ? r : w.call('asn_relay_acct_roster_report', { p_node: pc, p_accounts: rows }) }
const launch = (node, tenant, by, over = '') => `insert into relay.launches(tenant_id, node, requested_by, profile, name, cwd) values ('${tenant}', '${node}', '${by}', 'claude', '新人', 'C:/x')${over}`

const changes = {
  roster: (w, [, pc]) => w.roster(pc, [{ name: '新來的', engine: 'claude', status: 'busy' }]),
  rooms: (w, [phone, , user]) => w.call('asn_relay_group_create', { p_user: user, p_node: phone, p_name: '新群組', p_ai: [] }),
  launchers: (w, [, pc]) => w.call('asn_relay_set_launcher', { p_node: pc, p_launcher: { profiles: [{ id: 'claude', label: 'Claude' }], cwd_allow: ['C:/x'] } }),
  device_prefs: (w, [, , user]) => w.call('asn_account_device_prefs', { p_user: user, p_prefs: PREFS(1) }),
  chat_pins: (w, [, , user]) => w.call('asn_account_chat_pins', { p_user: user, p_pins: PINS(1) }),
  projects: (w, [, , user]) => w.call('asn_account_projects', { p_user: user, p_projects: PROJECTS(1) }),
  accounts: (w, [, pc]) => report(w, pc, accounts(80)),
}
const MINE = [PHN, W1, U1], THEIRS = [Q2, Q3, U2]

const waits = {
  launch: { seed: launch(W1, T1, PHN), take: w => w.call('asn_relay_launch_pending', { p_node: W1, p_again: true }), late: ['launches', 'created_at', '3 minutes'] },
  partner_op: { seed: `insert into relay.partner_ops(tenant_id, node, requested_by, name, op) values ('${T1}', '${W1}', '${PHN}', '小文', 'info')`, take: w => w.call('asn_relay_partner_op_pending', { p_node: W1, p_again: true }), late: ['partner_ops', 'created_at', '3 minutes'] },
  acct_switch: { seed: `insert into relay.account_switches(tenant_id, node, requested_by, vendor, email) values ('${T1}', '${W1}', '${PHN}', 'claude', 'a@x.y')`, take: async w => (await w.call('asn_relay_acct_switch_pending', { p_node: W1, p_again: true })).requests, late: ['account_switches', 'created_at', '4 minutes'] },
  secret_req: { seed: `insert into relay.secret_requests(tenant_id, owner_user, requester_node, program, purpose, pub, expires_at) values ('${T1}', '${U1}', '${PHN}', 'git', '推送', '${KEY}', now() + interval '2 minutes')`, take: async w => (await w.call('asn_relay_secret_pending', { p_actor: W1, p_signed_user: U1 })).requests, late: ['secret_requests', 'expires_at', '1 second'] },
  term_req: { seed: `insert into relay.term_requests(tenant_id, node, kind, term_id, body_hash) values ('${T1}', '${PHN}', 'send', 't1', '${'0'.repeat(64)}')`, take: async w => (await w.call('asn_relay_term_req_list', { p_actor: W1, p_signed_user: U1 })).requests, late: ['term_requests', 'expires_at', '1 second'] },
  view_req: { seed: `insert into relay.device_keys(node, tenant_id, sign_pub, platform) values ('${PHN}', '${T1}', '${KEY}', 'android'); insert into relay.term_views(id, from_node, to_node, window_name, expires_at) values (gen_random_uuid(), '${PHN}', '${W1}', '小文', now() + interval '2 minutes')`, take: async w => (await w.call('asn_relay_term_view_pending', { p_node: W1 })).requests, late: ['term_views', 'expires_at', '1 second'] },
  perm_req: { seed: `insert into relay.perm_requests(tenant_id, node, window_name, prompt_text, options, body_hash) values ('${T1}', '${W1}', '小文', '要不要', '["是","否"]', '${'0'.repeat(64)}')`, take: async w => (await w.call('asn_relay_perm_req_list', { p_actor: PHN, p_signed_user: U1 })).requests, late: ['perm_requests', 'expires_at', '1 second'] },
}
const CLEAR = ['launches', 'partner_ops', 'account_switches', 'secret_requests', 'term_requests', 'term_views', 'perm_requests'].map(t => `delete from relay.${t}`).join('; ')
const NONE = Object.fromEntries(Object.keys(waits).map(k => [k, false]))
const waiting = async (w, opt) => (await w.resume(W1, { marks: {} }, opt)).body.pending

const scenarios = {
  '每一樣變一次，只有那一樣說變了；再問一次就都沒變；別的帳號同樣的變動都不說': async w => {
    let { changed: marks } = (await w.resume(PHN, { marks: {} })).body
    assert.deepEqual(Object.keys(marks), [...MARK_KINDS])
    for (const kind of MARK_KINDS) {
      const theirs = await changes[kind](w, THEIRS)
      assert.ok(!theirs?.error, JSON.stringify(theirs))
      assert.deepEqual((await w.resume(PHN, { marks })).body.changed, {}, `別的帳號的 ${kind}`)
      const mine = await changes[kind](w, MINE)
      assert.ok(!mine?.error, JSON.stringify(mine))
      const r = (await w.resume(PHN, { marks })).body
      assert.deepEqual([Object.keys(r.changed), r.unsure], [[kind], undefined])
      marks = { ...marks, ...r.changed }
      assert.deepEqual((await w.resume(PHN, { marks })).body.changed, {}, kind)
    }
  },
  '只是同樣的內容再報一次、時間往前走，不算變；額度重新讀過才算': async w => {
    await report(w, W1, accounts(80))
    const { changed: marks } = (await w.resume(PHN, { marks: {} })).body
    await w.roster(W1, [{ name: '小文', engine: 'claude', status: 'idle' }])
    await w.db.exec(`update relay.nodes set last_seen_at = now() + interval '1 second'; update relay.partners set last_active_at = now(); update relay.nodes set launcher_at = now() + interval '1 minute'`)
    await w.db.exec(`update relay.asn_user_accounts set seen_at = now() - interval '1 hour', seen_node = '${PHN}'; update relay.asn_accounts set updated_at = now() - interval '1 hour'`)
    assert.deepEqual((await w.resume(PHN, { marks })).body.changed, {})
    await report(w, W1, accounts(80))
    assert.deepEqual((await w.resume(PHN, { marks })).body.changed, {}, '同一次讀數再報一次')
    await report(w, W1, accounts(80, 5))
    assert.deepEqual(Object.keys((await w.resume(PHN, { marks })).body.changed), ['accounts'], '數字一樣但重新讀過：畫面靠讀取時間判斷新舊')
  },
  '待辦：七種各自有在等才說有，跟真的去拿的那支函式一致；看幾次都不會把待辦拿走；過期就說沒有': async w => {
    assert.deepEqual(await waiting(w), NONE)
    for (const [kind, { seed, take }] of Object.entries(waits)) {
      await w.db.exec(seed)
      assert.deepEqual(await waiting(w), { ...NONE, [kind]: true }, kind)
      assert.deepEqual(await waiting(w), { ...NONE, [kind]: true }, `${kind} 再看一次還在`)
      const phone = (await w.resume(PHN, { marks: {} })).body.pending
      assert.deepEqual(phone, { ...NONE, [kind]: ['secret_req', 'term_req', 'perm_req'].includes(kind) }, `${kind} 同帳號另一台`)
      assert.deepEqual((await w.resume(Q3, { marks: {} }, { signed: U2, tenant: T2 })).body.pending, NONE, `${kind} 別的帳號`)
      assert.equal((await take(w)).length, 1, `${kind} 真的拿得到`)
      await w.db.exec(CLEAR)
    }
    for (const [kind, { seed, late: [table, col, gap] }] of Object.entries(waits)) {
      await w.db.exec(seed.replace(/insert into relay\.device_keys[^;]*;/, ''))
      await w.ago(table, col, 'true', gap)
      assert.deepEqual(await waiting(w), NONE, `${kind} 過期`)
    }
  },
  '待辦：拿走了但結果沒回來（斷線）、還會再給一次的，也說有；別台的、沒有本人簽章的密碼和核准不說': async w => {
    await w.db.exec(`${waits.launch.seed}; ${waits.partner_op.seed}; ${waits.acct_switch.seed}`)
    for (const k of ['launch', 'partner_op', 'acct_switch']) await waits[k].take(w)
    const three = { ...NONE, launch: true, partner_op: true, acct_switch: true }
    assert.deepEqual(await waiting(w), three)
    await w.db.exec(`update relay.launches set status = 'ok'; update relay.partner_ops set status = 'ok'; update relay.account_switches set status = 'ok'; ${waits.secret_req.seed}; ${waits.term_req.seed}`)
    assert.deepEqual(await waiting(w), { ...NONE, secret_req: true, term_req: true })
    const { secret_req: _, perm_req: __, ...UNSIGNED } = NONE
    assert.deepEqual(await waiting(w, { signed: null }), UNSIGNED)
    await w.db.exec(`update relay.secret_requests set target_node = '${PHN}'`)
    assert.deepEqual(await waiting(w), { ...NONE, term_req: true }, '指定別台回答的密碼請求')
    await w.db.exec(`update relay.term_requests set node = '${W1}', status = 'approved'`)
    assert.deepEqual(await waiting(w, { signed: null }), { ...UNSIGNED, term_req: true }, '核准好了等這台去拿')
    assert.equal((await w.resume(Q3, { marks: {} }, { signed: U2, tenant: T2 })).body.pending.term_req, false)
    await w.db.exec(`${CLEAR}; ${waits.launch.seed}; ${waits.acct_switch.seed}`)
    for (const k of ['launch', 'acct_switch']) await waits[k].take(w)
    await w.ago('account_switches', 'taken_at', 'true', '9 minutes 50 seconds')
    assert.equal((await waiting(w)).acct_switch, true, '帳號切換拿走還沒滿十分鐘')
    await w.ago('account_switches', 'taken_at', 'true', '10 minutes 1 second')
    assert.deepEqual(await waiting(w), { ...NONE, launch: true }, '帳號切換拿走超過十分鐘就算了')
    const cancel = set => w.db.exec(`update relay.launches set ${set}`)
    await cancel(`cancel_status = 'pending', cancel_by = '${PHN}', cancel_at = now()`)
    assert.equal((await waiting(w)).launch, true, '有人要取消')
    assert.equal((await w.call('asn_relay_launch_cancels_pending', { p_node: W1 })).length, 1)
    assert.equal((await waiting(w)).launch, false, '取消拿走了，還在兩分鐘內')
    await w.db.exec('begin')
    await w.ago('launches', 'cancel_taken_at', 'true', '2 minutes')
    assert.equal((await waiting(w)).launch, true, '取消拿走剛好兩分鐘')
    await w.db.exec('rollback')
    await w.ago('launches', 'cancel_taken_at', 'true', '3 minutes')
    assert.equal((await waiting(w)).launch, true, '取消拿走後一直沒回報，要再去一次讓後台收尾')
    await w.call('asn_relay_launch_cancels_pending', { p_node: W1 })
    assert.equal((await waiting(w)).launch, false)
  },
  '待辦：權限框照用戶端看得到的說：這台顯示不了的種類不說，回答過就沒有': async w => {
    await w.db.exec(waits.perm_req.seed.replace('body_hash)', 'body_hash, ask_kind)').replace(/'\)$/, "', 'window')"))
    const both = async () => [(await w.resume(PHN, { marks: {} })).body.pending.perm_req, (await waits.perm_req.take(w)).length]
    assert.deepEqual(await both(), [false, 0], '這支手機還不會顯示這種框')
    await w.db.exec(`update relay.nodes set caps = '{"ask_show":1}', caps_at = now() where id = '${PHN}'; insert into relay.asn_presence(node, window_name, version, status) values ('${PHN}', 'ASN', '0.4.27', 'online')`)
    assert.deepEqual(await both(), [true, 1])
    await w.db.exec(`update relay.perm_requests set status = 'decided', prompt_text = null, options = null`)
    assert.deepEqual(await both(), [false, 0])
  },
  '名單沒變：名字一樣就把時間往後延，不用整份重報；對不上回 false、什麼都不動；不能報名單的節點不行': async w => {
    await w.ago('roster', 'seen_at', 'true', '9 minutes')
    await w.ago('reports', 'updated_at', "kind = 'roster'", '9 minutes')
    const seen = async () => (await w.q(`select bool_and(seen_at > now() - interval '1 minute') r from relay.roster where node = '${W1}'`))[0].r
    const online = async () => (await w.call('asn_relay_list', { p_tenant: T1 })).find(n => n.id === W1).agents.map(a => a.name)
    assert.deepEqual(await online(), [])
    for (const names of [[], ['小武'], ['小文', '小武']]) {
      assert.equal((await w.resume(W1, { marks: {}, roster_names: names })).body.roster_kept, false)
      assert.equal(await seen(), false)
    }
    const r = (await w.resume(W1, { marks: {}, roster_names: ['小文', '小文'] })).body
    assert.equal(r.roster_kept, true)
    assert.equal(await seen(), true)
    assert.deepEqual(await online(), ['小文'])
    const fresh = await w.q(`select r.node, r.seen_at > now() - interval '1 minute' s, p.updated_at > now() - interval '1 minute' p from relay.roster r join relay.reports p on p.node = r.node and p.kind = 'roster' order by r.node`)
    assert.deepEqual(fresh, [{ node: Q3, s: false, p: false }, { node: W1, s: true, p: true }], '別台的不動')
    assert.equal((await w.q(`select status from relay.roster where node = '${W1}'`))[0].status, 'idle')
    assert.deepEqual(await w.call('asn_relay_roster_keep', { p_node: PHN, p_names: [] }), { error: 'forbidden' })
    assert.deepEqual(await w.call('asn_relay_roster_keep', { p_node: W1, p_names: { a: 1 } }), { error: 'bad_request' })
    assert.deepEqual(await w.call('asn_relay_roster_keep', { p_node: W1, p_names: Array.from({ length: 101 }, String) }), { error: 'bad_request' })
    await w.db.exec(`update relay.nodes set status = 'revoked' where id = '${W1}'`)
    assert.deepEqual(await w.call('asn_relay_roster_keep', { p_node: W1, p_names: ['小文'] }), { error: 'forbidden' })
  },
  '同一次也算在線：補漏帶在線內容，這台就在線，帶十分鐘第 9 分鐘還在線': async w => {
    const online = async () => (await w.q(`select relay.node_online('${W1}') r`))[0].r
    await w.db.exec(`update relay.nodes set last_seen_at = null where id = '${W1}'; delete from relay.roster where node = '${W1}'`)
    assert.equal(await online(), false)
    const body = { window_name: 'ASN', version: '0.4.27', status: 'online', psm: null, foreground: null, next_within: 600 }
    assert.equal((await w.resume(W1, { marks: {}, presence: body })).body.presence.live_seconds, 600)
    assert.equal(await online(), true)
    await w.db.exec(`update relay.asn_presence set updated_at = updated_at - interval '9 minutes', live_until = live_until - interval '9 minutes'`)
    assert.equal(await online(), true)
  },
  '待辦：網頁要看畫面，這台的版本夠新才說有，跟真的去拿的一致': async w => {
    await w.db.exec(`${waits.view_req.seed}; update relay.nodes set kind = 'web', key_hash = 'web:abc', created_via = 'web-login', platform = 'web', role = 'member', device_id = null where id = '${PHN}'`)
    const both = async () => [(await waiting(w)).view_req, (await waits.view_req.take(w)).length]
    assert.deepEqual(await both(), [false, 0], '這台沒有回報版本')
    await w.db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${W1}', 'ASN', '0.4.23', 'online')`)
    assert.deepEqual(await both(), [false, 0], '這台太舊')
    await w.db.exec("update relay.asn_presence set version = '0.4.24'")
    assert.deepEqual(await both(), [true, 1])
  },
}
const names = Object.keys(scenarios)
const run = async (sql, red) => {
  for (const [name, fn] of Object.entries(scenarios).filter(([n]) => !red || red.includes(n))) {
    const outcome = await useThenClose(await world(sql), fn).then(() => 'green', e => {
      if (red) return 'red'
      e.message = `${name}：${e.message}`
      throw e
    })
    if (red?.includes(name)) assert.equal(outcome, 'red', name)
  }
}
const cut = (from, to) => {
  const sql = mig.replace(from, to)
  assert.notEqual(sql, mig, from)
  return runnable(sql)
}
const quiet = async fn => {
  const { error, warn } = console
  console.error = console.warn = () => {}
  try { await fn() } finally { Object.assign(console, { error, warn }) }
}

test('#8822 實跑：哪幾樣變了、有沒有待辦、名單沒變、算在線', { skip }, () => run(runnable(mig)))

test('#8822 還原驗證：沒套這支或套了回復檔，待辦和名單沒變那幾條紅', { skip }, () => quiet(async () => {
  const red = names.filter(n => /待辦|名單沒變/.test(n))
  await run('', [names[0], ...red])
  await run(`${runnable(mig)}\n${runnable(down)}`, [names[0], ...red])
}))

test('#8822 還原驗證：拿掉過期、再給一次、本人、名字比對，各自那條紅', { skip }, () => quiet(async () => {
  const [, , WAIT, AGAIN, PERM, KEEP] = names, WEB = names.at(-1)
  await run(cut("l.status = 'pending' and l.created_at > now() - interval '2 minutes'", "l.status = 'pending'"), [WAIT])
  await run(cut("(o.status = 'taken' and o.again)", 'false'), [AGAIN])
  await run(cut('case when public.asn_user_owns_node(p_signed_user, p_node) then p_signed_user end', `'${U1}'::uuid`), [AGAIN])
  await run(cut(/if v_names is distinct from[\s\S]*?end if;/, ''), [KEEP])
  await run(cut("seen_at = now() where node = p_node;", 'seen_at = now();'), [KEEP])
  for (const one of ['l.node = me.node and ', 'o.node = me.node and ', 's.node = me.node and ', 'v.to_node = me.node and ']) await run(cut(one, ''), [WAIT])
  await run(cut("t.status = 'approved' and t.node = me.node", "t.status = 'approved'"), [AGAIN])
  await run(cut('and (r.target_node is null or r.target_node = me.node)', ''), [AGAIN])
  await run(cut('and (r.ask_kind is null or relay.ask_show_ok(me.node, r.ask_kind))', ''), [PERM])
  await run(cut("r.status = 'pending' and r.expires_at > now() and me.person", 'r.expires_at > now() and me.person'), [PERM])
  await run(cut('and r.expires_at > now() and me.person is not null', 'and me.person is not null'), [WAIT])
  await run(cut('and public.asn_user_owns_node(me.person, r.node)', ''), [WAIT])
  await run(cut("s.taken_at > now() - interval '10 minutes'", "s.taken_at > now() - interval '11 minutes'"), [AGAIN])
  await run(cut('l.cancel_taken_at <= now()', 'l.cancel_taken_at < now()'), [AGAIN])
  await run(cut(' or relay.web_view_version_ok(me.node))', ' or true)'), [WEB])
  await run(cut(/\s+or \(l\.cancel_status = 'taken'[^)]*\)[^)]*\)/, ''), [AGAIN])
}))
