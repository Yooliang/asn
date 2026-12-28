import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NEW, PC, PHN, get, pc, phone, post, skip, world } from './_retry_world.mjs'
import { createAccountsUi } from '../../app/ui/lib/account/claude-accounts.mjs'
import { switchRowKey } from '../../app/ui/lib/account/switch-result.mjs'

const F = '20261227600000_acct_switch_again'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read(`../migrations/${F}.sql`), down = read(`../rollback/${F}_down.sql`)
const A = 'a@x.test', B = 'b@x.test'

closeAtEnd()

async function setup() {
  const w = await world()
  await w.db.exec(`update relay.account_switches set status = 'failed', done_at = now();
    insert into relay.asn_accounts(node, accounts) values ('${PC}', '[{"vendor":"claude","email":"${A}"},{"vendor":"claude","email":"${B}"},{"vendor":"grok","email":"${B}"}]') on conflict (node) do update set accounts = excluded.accounts;
    update relay.asn_presence set updated_at = now() where node = '${PC}';
    update relay.nodes set role = 'owner' where id = '${NEW}'`)
  const ask = (email = B, who = phone, vendor = 'claude') => w.call('acct_switch', post(who, { node: PC, vendor, email }))
  const take = async (again = true) => (await w.ok('acct_switch_pending', post(pc, again ? { again: true } : {}))).requests
  const status = async id => (await w.ok('acct_switch_status', post(phone, { ids: [id] }))).switches[0]
  const count = async () => (await w.db.query('select count(*)::int n from relay.account_switches where node = $1 and email = $2', [PC, B])).rows[0].n
  return { ...w, ask, take, status, count }
}

test('#8513 同一台發起、同一台目標、同一個帳號再送一次：回原本那筆，取走前後都一樣，不多一筆', { skip }, async () => {
  const w = await setup()
  const first = await w.ask()
  assert.equal(first.status, 200)
  assert.deepEqual((await w.ask()).body, first.body)
  assert.deepEqual((await w.take()).map(r => r.id), [first.body.id])
  assert.deepEqual((await w.ask()).body, first.body)
  assert.equal(await w.count(), 1)
  await w.ok('acct_switch_result', post(pc, { id: first.body.id, status: 'ok' }))
  const next = await w.ask()
  assert.equal(next.status, 200)
  assert.notEqual(next.body.id, first.body.id, '那筆有結果了就是新的一次')
})

test('#8513 換別的帳號、別的服務、或別台發起的：照舊回 busy', { skip }, async () => {
  const w = await setup()
  assert.equal((await w.ask()).status, 200)
  for (const [email, who, vendor] of [[A, phone, 'claude'], [B, phone, 'grok'], [B, { as: 'key-new' }, 'claude']]) {
    const r = await w.ask(email, who, vendor)
    assert.deepEqual([r.status, r.body.error], [409, 'busy'], `${email} ${vendor}`)
  }
})

test('#8513 那台取指令時回應斷掉：下一輪再給一次；回報過的、作廢的不給；舊版電腦照舊只給一次', { skip }, async () => {
  const w = await setup()
  const id = (await w.ask()).body.id
  const [lost] = await w.take()
  assert.deepEqual([lost.id, lost.taken_sec], [id, 0])
  assert.deepEqual(await w.take(false), [], '舊版電腦沒有說要再給，不會重複收到')
  await w.db.query(`update relay.account_switches set taken_at = taken_at - interval '125 seconds' where id = $1`, [id])
  const [again] = await w.take()
  assert.deepEqual([again.id, again.email, again.requested_by, again.signed], [id, B, PHN, true])
  assert.ok(again.taken_sec >= 125 && again.taken_sec < 180, String(again.taken_sec))
  assert.equal((await w.db.query('select now() - taken_at > interval \'2 minutes\' kept from relay.account_switches where id = $1', [id])).rows[0].kept, true, '再給一次不延長作廢的時間')
  await w.ok('acct_switch_result', post(pc, { id, status: 'ok' }))
  assert.deepEqual(await w.take(), [])
  const old = (await w.ask()).body.id
  assert.deepEqual((await w.take(false)).map(r => r.id), [old])
  await w.db.query(`update relay.account_switches set taken_at = now() - interval '11 minutes' where id = $1`, [old])
  assert.deepEqual(await w.take(), [])
  assert.equal((await w.status(old)).status, 'failed')
})

test('#8513 真的畫面：送出時斷線，再按一次就接著看原本那筆，最後說已切換', { skip }, async () => {
  const w = await setup()
  let drop = true
  const api = {
    remoteRequest: async (node, email, vendor) => { const r = await w.ask(email, phone, vendor); if (drop) { drop = false; throw new Error('連不上 ASN，請檢查網路') } if (r.status !== 200) throw new Error(`acct_switch HTTP ${r.status} ${r.body.error}`); return r.body },
    remoteStatus: ids => w.ok('acct_switch_status', post(phone, { ids })),
    remoteList: node => w.ok('acct_list', get(phone, { node })), roster: async () => null,
  }
  const ui = createAccountsUi({ api, reactive: x => x, local: false, log: () => {}, sleep: async () => { for (const r of await w.take()) await w.ok('acct_switch_result', post(pc, { id: r.id, status: 'ok' })) } })
  const press = async () => { await ui.switchRow({ vendor: 'claude', email: B, node: PC, label: '工作機', synced: () => true }); return ui.state.rowSwitch[switchRowKey('claude', B, PC)] }
  assert.equal((await press()).phase, 'fail')
  const second = await press()
  assert.equal(second.phase, 'ok', second.text)
  assert.equal(await w.count(), 1)
})

test('#8513 更新檔重跑兩次、退回再套都能用；兩支函式只給 service_role、search_path 為空', { skip }, async () => {
  const w = await setup()
  const perms = async () => (await w.db.query(`select pg_get_function_identity_arguments(p.oid) args, p.prosecdef sec, p.proconfig cfg, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('service_role', p.oid, 'execute') svc
    from pg_proc p where p.proname in ('asn_relay_acct_switch', 'asn_relay_acct_switch_pending') order by p.proname, p.pronargs`)).rows
  await w.db.exec(read('../rollback/20261228173000_acct_switch_press_id_down.sql'))
  await w.db.exec(mig)
  const now = await perms()
  assert.deepEqual(now.map(r => r.args), ['p_actor text, p_node text, p_vendor text, p_email text, p_signed_user uuid', 'p_node text', 'p_node text, p_again boolean'])
  for (const r of now) assert.deepEqual([r.sec, r.cfg, r.anon, r.auth, r.svc], [true, ['search_path=""'], false, false, true], r.args)
  await w.db.exec(down)
  await w.db.exec(down)
  assert.equal((await perms()).length, 2)
  assert.equal((await w.ask()).status, 200)
  assert.deepEqual([(await w.ask()).status, (await w.take(false)).length], [409, 1])
  await w.db.exec(mig)
  assert.equal((await w.ask()).status, 200)
  assert.doesNotMatch(mig + down, /delete from|truncate|drop table|alter table|to (anon|authenticated|public);/i)
})
