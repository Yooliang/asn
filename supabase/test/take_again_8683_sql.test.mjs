import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { PC, PHN, PID, U1, pc, phone, post, skip, world } from './_retry_world.mjs'

const NAMES = ['20261228683000_perm_req_take_again', '20261228683100_launch_pending_again', '20261228683200_partner_op_pending_again', '20261228683300_asn_update_poll_again']
const up = n => runnable(readMigration(`${n}.sql`)), down = n => runnable(readMigration(`../rollback/${n}_down.sql`))
const HASH = 'a'.repeat(64), HASH2 = 'b'.repeat(64), PUB = 'a'.repeat(43), CIPHER = 'x'.repeat(120)
const LAUNCHER = JSON.stringify({ profiles: [{ id: 'claude', label: 'Claude', engine: 'claude' }], cwd_allow: ['C:/x'], max_per_hour: 20 })
const again = { again: true }

closeAtEnd()

async function setup() {
  const w = await world()
  await w.db.exec(`delete from relay.perm_requests; update relay.partner_ops set status = 'failed', done_at = now();
    update relay.nodes set launcher = '${LAUNCHER}', caps = '{"ask_serve":2,"ask_show":2}', caps_at = now() where id in ('${PC}', '${PHN}');
    insert into relay.asn_presence(node, window_name, version, status) values ('${PHN}', '手機', '0.4.20', 'online');
    update relay.asn_presence set updated_at = now()`)
  const pcDo = (action, body) => w.ok(action, post(pc, body)), phoneDo = (action, body) => w.ok(action, post(phone, body))
  const rows = async sql => (await w.db.query(sql)).rows
  const ago = (table, secs, cols = ['created_at', 'taken_at']) => w.db.exec(`update relay.${table} set ${cols.map(c => `${c} = ${c} - interval '${secs} seconds'`).join(', ')}`)
  const box = (o = {}) => w.call('perm_req_create', post(pc, { window_name: 'ai1', prompt_text: '要不要刪檔', complete: true, options: [{ n: 1, label: '是' }, { n: 2, label: '否' }], hash: HASH, ...o }))
  const loginBox = () => box({ window_name: 'ai9', prompt_text: '登入', options: [], ask_kind: 'login_code', login_url: 'https://claude.ai/oauth/authorize?code=true', req_pub: PUB })
  const update = (o = {}) => w.ok('asn_presence', post(pc, { window_name: 'W-ASN', version: '0.4.20', status: 'online', ...o }))
  return { ...w, pcDo, phoneDo, rows, ago, box, loginBox, update }
}
const cipherOf = async w => (await w.rows('select status, reply_cipher from relay.perm_requests')).map(r => [r.status, r.reply_cipher])
const denied = [['anon', 'false'], ['authenticated', 'false'], ['service_role', 'true']]

test('#8683 手機按了允許、電腦領的那次斷掉：下一輪再拿到同一個答案，回報後不再給，手機不再一直處理中', { skip }, async () => {
  const w = await setup()
  const { id } = (await w.box()).body
  await w.phoneDo('perm_req_decide', { id, choice_n: 1, hash: HASH })
  const [lost] = (await w.pcDo('perm_req_take', again)).requests
  assert.deepEqual([lost.id, lost.again, lost.taken_sec], [id, false, 0])
  await w.db.exec("update relay.perm_requests set taken_at = taken_at - interval '9 seconds'")
  const [got] = (await w.pcDo('perm_req_take', again)).requests
  assert.deepEqual([got.id, got.choice_n, got.body_hash, got.again], [id, 1, HASH, true])
  assert.ok(got.taken_sec >= 9 && got.taken_sec < 60, String(got.taken_sec))
  await w.pcDo('perm_req_result', { id, status: 'done' })
  assert.deepEqual((await w.pcDo('perm_req_take', again)).requests, [])
  assert.deepEqual((await w.phoneDo('perm_req_list')).recent.map(r => [r.id, r.status]), [[id, 'done']])
  assert.equal((await w.box()).status, 200, '同一扇視窗可以再問')
})

test('#8683 登入碼的密文留到電腦回報結果；沒回報就到期清掉，到期後不再給；舊版電腦照舊領走就清', { skip }, async () => {
  const w = await setup()
  const reply = async () => {
    const made = await w.loginBox()
    assert.equal(made.status, 200, JSON.stringify(made.body))
    await w.phoneDo('perm_req_reply', { id: made.body.id, hash: HASH, cipher: CIPHER })
    return made.body.id
  }
  const id = await reply()
  for (const more of [false, true]) {
    const [got] = (await w.pcDo('perm_req_take', again)).requests
    assert.deepEqual([got.id, got.cipher, got.again], [id, CIPHER, more])
  }
  assert.deepEqual(await cipherOf(w), [['taken', CIPHER]])
  await w.pcDo('perm_req_result', { id, status: 'done' })
  assert.deepEqual(await cipherOf(w), [['done', null]])
  await w.db.exec('delete from relay.perm_requests')
  await reply()
  await w.pcDo('perm_req_take', again)
  await w.db.exec("update relay.perm_requests set expires_at = now() - interval '1 second'")
  assert.deepEqual((await w.pcDo('perm_req_take', again)).requests, [])
  assert.deepEqual(await cipherOf(w), [['expired', null]])
  await w.db.exec('delete from relay.perm_requests')
  const old = await reply()
  assert.deepEqual((await w.pcDo('perm_req_take')).requests, [{ id: old, window_name: 'ai9', partner_id: null, choice_n: null, body_hash: HASH, launch_id: null, ask_kind: 'login_code', cipher: CIPHER }], '舊版電腦拿到的欄位一個都沒變')
  assert.deepEqual(await cipherOf(w), [['taken', null]])
  assert.deepEqual((await w.pcDo('perm_req_take', again)).requests, [], '舊版領走的不會因為更新後再給一次')
})

test('#8683 開新夥伴、夥伴操作：取件斷掉下一輪再給，回報過的不給；舊版電腦照舊，它領走的更新後也不再給', { skip }, async () => {
  const w = await setup()
  const kinds = [
    ['launch_pending', 'launches', 'launch_result', name => ['launch', { node: PC, profile: 'claude', name, cwd: 'C:/x', first_message: '早安' }]],
    ['partner_op_pending', 'ops', 'partner_op_result', () => ['partner_op', { node: PC, partner_id: PID, op: 'close' }]],
  ]
  for (const [take, key, result, ask] of kinds) {
    const press = async name => (await w.phoneDo(...ask(name))).id
    const took = async body => (await w.pcDo(take, body))[key]
    const id = await press('小助手')
    const [first] = await took(again)
    assert.deepEqual([first.id, first.again, first.taken_sec, first.age_sec], [id, false, 0, 0], take)
    await w.ago(key === 'ops' ? 'partner_ops' : 'launches', 40)
    const [more] = await took(again)
    const { again: _a, taken_sec, age_sec, ...same } = more
    const { again: _b, taken_sec: _t, age_sec: _g, ...before } = first
    assert.deepEqual({ ...same, created_at: 0 }, { ...before, created_at: 0 }, '內容一樣')
    assert.ok(more.again === true && taken_sec >= 40 && age_sec >= 40, JSON.stringify(more))
    assert.deepEqual(await took(), [], '沒說要再給就不給')
    await w.pcDo(result, { id, status: 'failed', detail: '沒有' })
    assert.deepEqual(await took(again), [])
    const old = await press('小助手二')
    const [plain] = await took()
    assert.deepEqual([plain.id, Object.hasOwn(plain, 'again'), Object.hasOwn(plain, 'taken_sec')], [old, false, false])
    assert.deepEqual(await took(again), [], '舊版領走的不再給')
  }
})

test('#8683 已經按了取消的開窗不再給一次', { skip }, async () => {
  const w = await setup()
  const { id } = await w.phoneDo('launch', { node: PC, profile: 'claude', name: '小助手', cwd: 'C:/x' })
  await w.pcDo('launch_pending', again)
  await w.phoneDo('launch_cancel', { id })
  const got = await w.pcDo('launch_pending', again)
  assert.deepEqual([got.launches, got.cancels.map(c => c.id)], [[], [id]])
})

test('#8683 開新夥伴領走五分鐘沒結果：畫面說沒成功、名字放開；晚到的結果照樣算；沒到五分鐘照舊', { skip }, async () => {
  const w = await setup()
  const want = { node: PC, profile: 'claude', name: '小助手', cwd: 'C:/x' }
  const { id } = await w.phoneDo('launch', want)
  await w.pcDo('launch_pending')
  const seen = async () => (await w.phoneDo('launchers', { ids: [id] })).launches.map(l => [l.status, l.detail])[0]
  await w.ago('launches', 290)
  assert.deepEqual(await seen(), ['taken', null])
  assert.equal((await w.call('launch', post(phone, want))).body.error, 'name_taken')
  await w.ago('launches', 20)
  const [status, why] = await seen()
  assert.equal(status, 'failed')
  assert.match(why, /一直沒有回報結果.*再開一次/)
  assert.equal((await w.call('launch', post(phone, want))).status, 200)
  await w.pcDo('launch_result', { id, status: 'ok', detail: '小助手 已開啟' })
  assert.deepEqual(await seen(), ['ok', '小助手 已開啟'])
})

test('#8683 遠端更新：回應斷掉下一次在線回報再給同一筆，回報結果或換了版本就停；舊版電腦照舊', { skip }, async () => {
  const w = await setup()
  const ask = () => w.rpc('asn_update_request', { p_user: U1, p_node: PC })
  await ask()
  const first = await w.update(again), more = await w.update(again)
  assert.deepEqual([first.update_requested, first.update_request.again, more.update_requested, more.update_request.again], [true, false, true, true])
  assert.equal(first.update_request.id, more.update_request.id)
  assert.equal((await w.update()).update_requested, undefined)
  await w.pcDo('asn_update_result', { ok: false, detail: '下載失敗' })
  assert.equal((await w.update(again)).update_requested, undefined)
  await w.db.exec("update relay.asn_update_requests set updated_at = now() - interval '2 minutes', requested_at = now() - interval '2 minutes'")
  await ask()
  const next = await w.update()
  assert.deepEqual([next.update_requested, next.update_request], [true, undefined])
  assert.equal((await w.update(again)).update_requested, undefined, '舊版領走的不再給')
  await w.db.exec('delete from relay.asn_update_requests')
  await ask()
  await w.update(again)
  assert.equal((await w.update({ ...again, version: '0.4.21' })).update_requested, undefined)
  assert.deepEqual(await w.rows('select node from relay.asn_update_requests'), [], '換了版本就是更新好了')
})

test('#8683 十二扇視窗各等一小時，框過期自動重開不算次數，新視窗的詢問送得到手機；一直問新的照舊擋', { skip }, async () => {
  const w = await setup()
  for (let round = 0; round < 6; round++) {
    for (let n = 1; n <= 11; n++) assert.equal((await w.box({ window_name: `ai${n}` })).status, 200, `第 ${round} 輪第 ${n} 扇`)
    if (round < 5) await w.ago('perm_requests', 601, ['created_at', 'expires_at'])
  }
  const twelfth = await w.box({ window_name: 'ai12' })
  assert.equal(twelfth.status, 200)
  assert.ok((await w.phoneDo('perm_req_list')).requests.some(r => r.id === twelfth.body.id))
  assert.equal((await w.rows('select count(*)::int n from relay.perm_requests where not reopened'))[0].n, 12)

  await w.db.exec('delete from relay.perm_requests')
  const once = async (hash, how) => {
    const r = await w.box({ hash })
    if (r.status !== 200) return r.body.error
    if (how === 'expired') await w.db.exec("update relay.perm_requests set expires_at = now() - interval '1 second' where status = 'pending'")
    else await w.pcDo('perm_req_result', { id: r.body.id, status: how })
  }
  for (const [how, hashes] of [['cancelled', [HASH]], ['done', [HASH]], ['expired', [HASH, HASH2]]]) {
    await w.db.exec('delete from relay.perm_requests')
    for (let i = 0; i < 60; i++) assert.equal(await once(hashes[i % hashes.length], how), undefined, `${how} ${i}`)
    assert.equal(await once(hashes[0], how), 'rate_limited', `${how}：不是同一個框過期重開，照算`)
  }
  assert.equal(await once(HASH2, 'expired'), undefined, '次數用完了，還在等的那個框照樣重開')
})

test('#8683 新的入口配還沒更新的資料庫：帶不帶「再給一次」都照舊給；反過來舊入口配新資料庫由上面幾條守', { skip }, async () => {
  const w = await setup()
  for (const n of [...NAMES].reverse()) await w.db.exec(down(n))
  const { relayWorld } = await import('./_relay_entry.mjs')
  const o = await relayWorld(w.db)
  const pcDo = async (action, body) => (await o.call(action, post(pc, body))).body, phoneDo = async (action, body) => (await o.call(action, post(phone, body))).body
  const { id } = await phoneDo('launch', { node: PC, profile: 'claude', name: '小助手', cwd: 'C:/x' })
  assert.deepEqual((await pcDo('launch_pending', again)).launches.map(l => l.id), [id])
  assert.deepEqual((await pcDo('launch_pending', again)).launches, [])
  const op = await phoneDo('partner_op', { node: PC, partner_id: PID, op: 'info' })
  assert.deepEqual((await pcDo('partner_op_pending', again)).ops.map(l => l.id), [op.id])
  const box = await pcDo('perm_req_create', { window_name: 'ai1', prompt_text: '要不要', complete: true, options: [{ n: 1, label: '是' }], hash: HASH })
  await phoneDo('perm_req_decide', { id: box.id, choice_n: 1, hash: HASH })
  assert.deepEqual((await pcDo('perm_req_take', again)).requests.map(r => r.id), [box.id])
  await o.rpc('asn_update_request', { p_user: U1, p_node: PC })
  const body = { window_name: 'W-ASN', version: '0.4.20', status: 'online', ...again }
  assert.equal((await pcDo('asn_presence', body)).update_requested, true)
  assert.equal((await pcDo('asn_presence', body)).update_requested, undefined)
})

test('#8683 更新檔重跑兩次、退回再套都能用；手上有密文時也退得回去；新函式只給 service_role', { skip }, async () => {
  const w = await setup()
  const made = (await w.loginBox()).body
  await w.phoneDo('perm_req_reply', { id: made.id, hash: HASH, cipher: CIPHER })
  await w.pcDo('perm_req_take', again)
  for (const n of [...NAMES, ...NAMES]) await w.db.exec(up(n))
  for (const n of [...NAMES].reverse()) await w.db.exec(down(n))
  assert.deepEqual(await cipherOf(w), [['taken', null]])
  for (const n of NAMES) await w.db.exec(up(n))
  const fns = [['asn_relay_perm_req_take', 'text, boolean'], ['asn_relay_launch_pending', 'text, boolean'], ['asn_relay_partner_op_pending', 'text, boolean'], ['asn_relay_asn_update_poll', 'text, text, boolean']]
  for (const [fn, args] of fns) {
    const [f] = await w.rows(`select prosecdef d, proconfig::text c from pg_proc where oid = 'public.${fn}(${args})'::regprocedure`)
    assert.deepEqual([f.d, f.c], [true, '{"search_path=\\"\\""}'], fn)
    for (const [role, can] of denied) assert.equal(String((await w.rows(`select has_function_privilege('${role}', 'public.${fn}(${args})', 'execute') ok`))[0].ok), can, `${fn} ${role}`)
  }
})
