import { closeAtEnd, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { skip, U1, U2, PC, PH, PH_OLD, OTHER, OTHER_PH, HASH, HASH2, boot, rpc, caps, list, decide, take, read } from './_perm_ask_boot.mjs'

closeAtEnd()

const F = '20261219180000_perm_req_login_code.sql'
const AGAIN = '20261228683000_perm_req_take_again.sql'
const READING = '20261230191000_perm_req_reading.sql'
const TYPED = '20261231921000_perm_req_marks.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const URL_OK = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz'
const PUB = 'A'.repeat(43)
const CIPHER = 'B'.repeat(120)

const mk = (db, o = {}) => rpc(db, 'asn_relay_perm_req_create', {
  p_node: o.node ?? PC, p_window_name: o.name ?? '小甲', p_prompt_text: o.text ?? '等你貼授權碼', p_complete: true,
  p_options: JSON.stringify(o.options ?? []), p_hash: o.hash ?? HASH, p_options_full: null, p_risk: null, p_full_len: null,
  ...(o.kind === null ? {} : { p_ask_kind: o.kind ?? 'login_code' }),
  ...(o.url === null ? {} : { p_login_url: o.url ?? URL_OK }),
  ...(o.pub === null ? {} : { p_req_pub: o.pub ?? PUB }),
})
const reply = (db, id, o = {}) => rpc(db, 'asn_relay_perm_req_reply', { p_actor: o.actor ?? PH, p_signed_user: o.user === undefined ? U1 : o.user, p_id: id, p_hash: o.hash ?? HASH, p_cipher: o.cipher === undefined ? CIPHER : o.cipher })
const result = (db, id, status, node = PC) => rpc(db, 'asn_relay_perm_req_result', { p_node: node, p_id: id, p_status: status, p_detail: null })
const row = async (db, id) => (await db.query('select * from relay.perm_requests where id = $1', [id])).rows[0]
const count = async (db, where = 'true') => (await db.query(`select count(*)::int c from relay.perm_requests where ${where}`)).rows[0].c
const ready = async (o = {}) => {
  const db = await boot({ upTo: () => true, ...o })
  await caps(db, PC, { ask_serve: 1 })
  await caps(db, PH, { ask_show: 2 })
  return db
}
const fill = (db, kind, n) => db.query(`insert into relay.perm_requests (tenant_id, node, window_name, body_hash, status, ask_kind, detail)
  select tenant_id, id, '填' || g, $1, 'done', $2, 'x' from relay.nodes, generate_series(1, $3::int) g where id = $4`, [HASH, kind, n, PC])

test('建立：沒有值 2 的觀看端回 no_viewer，值 1 的看不到；一般詢問照舊；過期是 4 分鐘、只敲值 2 的設備', { skip }, async () => {
  const db = await boot({ upTo: () => true })
  await caps(db, PC, { ask_serve: 1 })
  await caps(db, PH, { ask_show: 1 })
  assert.deepEqual(await mk(db), { error: 'no_viewer' })
  assert.ok((await mk(db, { kind: 'window', name: '一般', url: null, pub: null })).id, '值 1 的觀看端照樣收得到一般詢問')
  await caps(db, PH, { ask_show: 2 })
  await caps(db, PH_OLD, { ask_show: 1 })
  const c = await mk(db)
  assert.ok(c.id, JSON.stringify(c))
  assert.equal(c.gated, true)
  assert.deepEqual(c.bell_topics, ['bell-phn1a1'], '值 1 的設備不敲門鈴')
  const s = (await db.query('select extract(epoch from expires_at - created_at)::int s from relay.perm_requests where id = $1', [c.id])).rows[0].s
  assert.equal(s, 240)
  assert.equal((await db.query('select extract(epoch from expires_at - created_at)::int s from relay.perm_requests where window_name = $1', ['一般'])).rows[0].s, 600)
})

test('建立：網址與公鑰只有 login_code 收，壞的一律 bad_request 而且沒有建任何一筆', { skip }, async () => {
  const db = await ready()
  const bads = [
    { url: 'https://evil.example/oauth/authorize?x=1' }, { url: 'https://claude.ai.evil.example/oauth/authorize' }, { url: 'https://claude.ai@evil.example/oauth/authorize' },
    { url: 'https://claude.ai/login' }, { url: 'https://claude.ai/oauth/authorizeX' }, { url: 'https://claude.ai/oauth/authorize/../../x' }, { url: 'https://claude.ai/oauth/authorize/%2e%2e/x' }, { url: 'https://claude.ai/oauth/authorize/./x' }, { url: 'http://claude.ai/oauth/authorize' }, { url: 'https://claude.ai/oauth/authorize?a b' },
    { url: 'https://claude.ai/oauth/authorize?' + 'a'.repeat(2100) }, { url: null }, { pub: null }, { pub: 'A'.repeat(42) }, { pub: 'A'.repeat(44) }, { pub: 'A'.repeat(42) + '!' },
    { kind: 'window', pub: null }, { kind: 'window', url: null }, { kind: 'login', pub: null }, { kind: null, pub: null },
  ]
  for (const [i, b] of bads.entries()) assert.deepEqual(await mk(db, { name: `壞${i}`, ...b }), { error: 'bad_request' }, JSON.stringify(b))
  assert.equal(await count(db), 0)
  for (const [i, u] of ['https://claude.com/cai/oauth/authorize?code=true', 'https://claude.ai:443/oauth/authorize', 'https://console.anthropic.com/oauth/authorize#x'].entries()) assert.ok((await mk(db, { name: `好${i}`, url: u })).id, u)
})

test('列清單：值 2 的本人設備才看得到網址與公鑰；值 1、別人的設備看不到；舊格式的列沒有這兩個鍵', { skip }, async () => {
  const db = await ready()
  await caps(db, PH_OLD, { ask_show: 1 })
  await caps(db, OTHER_PH, { ask_show: 2 })
  const c = await mk(db)
  const plain = await mk(db, { name: '舊種類', kind: null, url: null, pub: null, options: [{ n: 1, label: 'Yes' }], hash: HASH2 })
  assert.ok(plain.id)
  const mine = (await list(db, PH)).requests
  assert.equal(mine.length, 2)
  const l = mine.find(r => r.id === c.id)
  assert.deepEqual([l.ask_kind, l.login_url, l.req_pub], ['login_code', URL_OK, PUB])
  const p = mine.find(r => r.id === plain.id)
  assert.equal('login_url' in p, false)
  assert.equal('req_pub' in p, false)
  assert.deepEqual((await list(db, PH_OLD)).requests.map(r => r.id), [plain.id])
  assert.deepEqual((await list(db, OTHER_PH, U2)).requests, [])
  assert.deepEqual(await list(db, PH, U2), { error: 'forbidden' })
})

test('回覆：本人、等待回覆、雜湊對上才收，只收一次；密文存起來、網址與公鑰同時清空', { skip }, async () => {
  const db = await ready()
  const c = await mk(db)
  assert.deepEqual(await reply(db, c.id), { ok: true, status: 'decided', bell_topic: 'bell-wrk9b2' })
  const r = await row(db, c.id)
  assert.deepEqual([r.status, r.reply_cipher, r.login_url, r.req_pub, r.prompt_text, r.decided_by], ['decided', CIPHER, null, null, null, U1])
  assert.deepEqual(await reply(db, c.id, { cipher: 'C'.repeat(120) }), { error: 'already_answered' })
  assert.equal((await row(db, c.id)).reply_cipher, CIPHER, '第二次沒有覆蓋')
})

test('回覆：各種不該收的都拒絕，請求原封不動還是等待回覆', { skip }, async () => {
  const db = await ready()
  await caps(db, PH_OLD, { ask_show: 1 })
  await caps(db, OTHER, { ask_serve: 1 })
  await caps(db, OTHER_PH, { ask_show: 2 })
  const c = await mk(db)
  const foreign = await mk(db, { node: OTHER, name: '外人' })
  const win = await mk(db, { name: '視窗', kind: 'window', url: null, pub: null, hash: HASH2, options: [{ n: 1, label: 'Yes' }] })
  assert.ok(foreign.id && win.id)
  const NOPE = '99999999-9999-4999-8999-999999999999'
  const cases = [
    ['沒簽章', reply(db, c.id, { user: null }), 'forbidden'],
    ['別人簽章', reply(db, c.id, { user: U2 }), 'forbidden'],
    ['不是自己的設備', reply(db, c.id, { actor: OTHER_PH }), 'forbidden'],
    ['別人的請求', reply(db, foreign.id), 'forbidden'],
    ['雜湊對不上', reply(db, c.id, { hash: HASH2 }), 'hash_mismatch'],
    ['雜湊格式不對', reply(db, c.id, { hash: 'zz' }), 'bad_request'],
    ['密文太短', reply(db, c.id, { cipher: 'B'.repeat(99) }), 'bad_cipher'],
    ['密文太長', reply(db, c.id, { cipher: 'B'.repeat(2049) }), 'bad_cipher'],
    ['密文有不該有的字', reply(db, c.id, { cipher: 'B'.repeat(119) + '+' }), 'bad_cipher'],
    ['沒有密文', reply(db, c.id, { cipher: null }), 'bad_cipher'],
    ['沒有這個請求', reply(db, NOPE), 'not_found'],
    ['不是 login_code 的請求', reply(db, win.id, { hash: HASH2 }), 'not_found'],
    ['值 1 的設備', reply(db, c.id, { actor: PH_OLD }), 'not_found'],
  ]
  for (const [name, p, want] of cases) assert.deepEqual(await p, { error: want }, name)
  const r = await row(db, c.id)
  assert.deepEqual([r.status, r.reply_cipher, r.login_url], ['pending', null, URL_OK])
  await db.query("update relay.perm_requests set expires_at = now() - interval '1 minute' where id = $1", [c.id])
  assert.deepEqual(await reply(db, c.id), { error: 'not_found' }, '過期的不收')
  const e = await row(db, c.id)
  assert.deepEqual([e.status, e.login_url, e.req_pub, e.reply_cipher], ['expired', null, null, null])
})

test('領取：密文多回一次並在同一個動作清空；再領沒有；其他種類的領取回應沒有密文鍵', { skip }, async () => {
  const db = await ready()
  const c = await mk(db)
  const plain = await mk(db, { name: '舊種類', kind: null, url: null, pub: null, options: [{ n: 1, label: 'Yes' }], hash: HASH2 })
  await reply(db, c.id)
  assert.equal((await decide(db, plain.id, { hash: HASH2 })).status, 'decided')
  const t = (await take(db)).requests
  assert.equal(t.length, 2)
  const got = t.find(r => r.id === c.id)
  assert.deepEqual([got.cipher, got.ask_kind, got.choice_n], [CIPHER, 'login_code', null])
  assert.equal('cipher' in t.find(r => r.id === plain.id), false)
  const r = await row(db, c.id)
  assert.deepEqual([r.status, r.reply_cipher], ['taken', null])
  assert.deepEqual((await take(db)).requests, [])
})

test('不留內容：撤回、失敗、完成、過期、決定都清空三欄；約束擋住沒清的寫法', { skip }, async () => {
  const db = await ready()
  const names = ['撤', '敗', '成']
  for (const [i, status] of ['cancelled', 'failed', 'done'].entries()) {
    const c = await mk(db, { name: names[i] })
    assert.deepEqual(await result(db, c.id, status), { ok: true })
    const r = await row(db, c.id)
    assert.deepEqual([r.status, r.login_url, r.req_pub, r.reply_cipher], [status, null, null, null], status)
  }
  const e = await mk(db, { name: '逾時' })
  await db.query("update relay.perm_requests set expires_at = now() - interval '1 minute' where id = $1", [e.id])
  await list(db, PH)
  const er = await row(db, e.id)
  assert.deepEqual([er.status, er.login_url, er.req_pub, er.reply_cipher], ['expired', null, null, null])
  const d = await mk(db, { name: '按', options: [{ n: 1, label: '放棄' }] })
  assert.equal((await decide(db, d.id, { n: 1 })).status, 'decided')
  const dr = await row(db, d.id)
  assert.deepEqual([dr.status, dr.login_url, dr.req_pub], ['decided', null, null])
  const p = await mk(db, { name: '約束' })
  await assert.rejects(db.query("update relay.perm_requests set status = 'done', prompt_text = null, options = null where id = $1", [p.id]), /perm_requests_login_no_content_after_pending/)
  await assert.rejects(db.query("update relay.perm_requests set reply_cipher = $2 where id = $1", [p.id, CIPHER]), /perm_requests_login_no_content_after_pending/)
  await assert.rejects(db.query("update relay.perm_requests set status = 'done', prompt_text = null, options = null, login_url = null, req_pub = null, reply_cipher = $2 where id = $1", [p.id, CIPHER]), /perm_requests_login_no_content_after_pending/)
  await assert.rejects(db.query("update relay.perm_requests set login_url = null where id = $1", [p.id]), /perm_requests_login_fields_check/)
  await assert.rejects(db.query("update relay.perm_requests set login_url = 'short' where id = $1", [p.id]), /perm_requests_login_fields_check/)
  await assert.rejects(db.query("update relay.perm_requests set ask_kind = 'window' where id = $1", [p.id]), /perm_requests_login_fields_check/)
})

test('上限：login_code 每小時 30 筆封頂，一般詢問的上限不受影響；一個小時前的不算', { skip }, async () => {
  const db = await ready()
  await fill(db, 'window', 30)
  assert.ok((await mk(db, { name: '還能建' })).id, '三十筆一般詢問不影響 login_code')
  await db.query("delete from relay.perm_requests where window_name = '還能建' or ask_kind = 'window'")
  await fill(db, 'login_code', 30)
  assert.deepEqual(await mk(db, { name: '超過' }), { error: 'rate_limited' })
  await db.query("update relay.perm_requests set created_at = now() - interval '2 hours' where ask_kind = 'login_code'")
  assert.ok((await mk(db, { name: '過了一小時' })).id)
})

test('舊簽章相容：不帶網址與公鑰的建立照舊；函式只剩兩個簽章；重建請求換新編號與新公鑰，舊編號的回覆打不進新請求', { skip }, async () => {
  const db = await ready()
  const old = await rpc(db, 'asn_relay_perm_req_create', { p_node: PC, p_window_name: '舊', p_prompt_text: 'x', p_complete: true, p_options: '[]', p_hash: HASH, p_options_full: null, p_risk: null, p_full_len: null, p_ask_kind: 'window' })
  assert.ok(old.id, JSON.stringify(old))
  assert.equal((await db.query("select count(*)::int c from pg_proc where proname = 'asn_relay_perm_req_create' and pronamespace = 'public'::regnamespace")).rows[0].c, 2)
  const c1 = await mk(db, { name: '重建' })
  assert.deepEqual(await mk(db, { name: '重建', hash: HASH2 }), { error: 'busy' })
  await result(db, c1.id, 'cancelled')
  const c2 = await mk(db, { name: '重建', hash: HASH2, pub: 'C'.repeat(43) })
  assert.notEqual(c1.id, c2.id)
  assert.deepEqual(await reply(db, c1.id), { error: 'not_found' })
  assert.deepEqual(await reply(db, c2.id), { error: 'hash_mismatch' })
  assert.equal((await reply(db, c2.id, { hash: HASH2 })).status, 'decided')
  assert.equal((await row(db, c1.id)).reply_cipher, null)
})

test('門檻整個關掉：補一支 migration 把門檻提到 99，既有的與新的 login_code 都不通，一般詢問照舊', { skip }, async () => {
  const db = await ready()
  const c = await mk(db, { options: [{ n: 1, label: '放棄' }] })
  await db.exec("create or replace function relay.login_code_min_cap() returns integer language sql immutable set search_path to '' as $function$ select 99; $function$;")
  assert.deepEqual((await list(db, PH)).requests, [])
  assert.deepEqual(await reply(db, c.id), { error: 'not_found' })
  assert.deepEqual(await decide(db, c.id), { error: 'not_found' })
  assert.deepEqual(await mk(db, { name: '新的' }), { error: 'no_viewer' })
  assert.ok((await mk(db, { name: '一般', kind: 'window', url: null, pub: null })).id)
})

test('回復：舊函式回來、新函式不在、login_code 的請求取消並清空、舊種類照舊；再套一次可以', { skip }, async () => {
  const db = await ready()
  const c = await mk(db)
  const plain = await mk(db, { name: '舊種類', kind: null, url: null, pub: null, options: [{ n: 1, label: 'Yes' }], hash: HASH2 })
  await db.exec(down)
  const fns = (await db.query("select proname from pg_proc where proname in ('asn_relay_perm_req_reply', 'ask_show_ok', 'node_cap_at_least', 'login_link_ok', 'login_code_min_cap', 'login_code_ttl', 'login_code_hourly_limit')")).rows
  assert.deepEqual(fns, [])
  const sigs = (await db.query("select pronargs n from pg_proc where proname = 'asn_relay_perm_req_create' and pronamespace = 'public'::regnamespace order by 1")).rows.map(r => r.n)
  assert.deepEqual(sigs, [6, 12])
  const r = await row(db, c.id)
  assert.deepEqual([r.status, r.login_url, r.req_pub, r.ask_kind], ['cancelled', null, null, null])
  assert.deepEqual((await list(db, PH)).requests.map(x => x.id), [plain.id])
  assert.equal((await decide(db, plain.id, { hash: HASH2 })).status, 'decided')
  assert.deepEqual(await rpc(db, 'asn_relay_perm_req_create', { p_node: PC, p_window_name: '回復後', p_prompt_text: 'x', p_complete: true, p_options: '[]', p_hash: HASH, p_options_full: null, p_risk: null, p_full_len: null, p_ask_kind: 'login_code' }), { error: 'bad_request' })
  await db.exec(mig)
  assert.ok((await mk(db, { name: '再套一次' })).id)
})

const inFn = (name, a, b) => s => {
  const i = s.indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  assert.ok(s.slice(i).includes(a), a)
  return s.slice(0, i) + s.slice(i).replace(a, () => b)
}
const MUTANTS = {
  '值 2 的門檻拿掉': s => s.replace("relay.node_cap_at_least(p_node, 'ask_show', relay.login_code_min_cap())", "relay.node_cap_fresh(p_node, 'ask_show')"),
  '回覆不驗雜湊': inFn('public.asn_relay_perm_req_reply', "if p_hash is distinct from r.body_hash then\n    return jsonb_build_object('error', 'hash_mismatch');\n  end if;\n", ''),
  '回覆不驗請求是本人的': inFn('public.asn_relay_perm_req_reply', "  if not public.asn_user_owns_node(p_signed_user, r.node) then\n    return jsonb_build_object('error', 'forbidden');\n  end if;\n", ''),
  '回覆不限只收一次': inFn('public.asn_relay_perm_req_reply', "  if r.status <> 'pending' then\n    return jsonb_build_object('error', 'already_answered');\n  end if;\n", ''),
  '建立不驗網址': inFn('public.asn_relay_perm_req_create', 'not relay.login_link_ok(p_login_url) or ', ''),
  '列清單不看門檻': inFn('public.asn_relay_perm_req_list', '\n      and (r.ask_kind is null or relay.ask_show_ok(p_actor, r.ask_kind));', ';'),
  '領取不清密文': s => s.replace("set status = 'taken', reply_cipher = null from src", "set status = 'taken' from src"),
  '結案不清三欄': inFn('public.asn_relay_perm_req_result', ', login_url = null, req_pub = null, reply_cipher = null\n', '\n'),
  '過期不清三欄': inFn('public.asn_relay_perm_req_expire', ', login_url = null, req_pub = null, reply_cipher = null, detail', ', detail'),
  '過期改十分鐘': s => s.replace("select interval '4 minutes';", "select interval '10 minutes';"),
  '上限改六十': s => s.replace('select 30;', 'select 60;'),
}
const t = async f => { try { return await f() } catch { return 'throws' } }
const redefined = mutate => s => { try { return mutate(s) } catch { return s } }
const probe = async mutate => useThenClose(await boot({ upTo: () => true, mutate: { [F]: mutate, [AGAIN]: redefined(mutate), [READING]: redefined(mutate), [TYPED]: redefined(mutate) } }), async db => {
  await caps(db, PC, { ask_serve: 1 })
  await caps(db, PH, { ask_show: 2 })
  await caps(db, PH_OLD, { ask_show: 1 })
  await caps(db, OTHER, { ask_serve: 1 })
  await caps(db, OTHER_PH, { ask_show: 2 })
  const out = {}
  const c = await mk(db)
  out.created = c.id ? [c.gated, c.bell_topics] : c
  out.badUrl = await t(() => mk(db, { name: '乙', url: 'https://evil.example/oauth/authorize' }))
  out.ttl = await t(async () => (await db.query('select extract(epoch from expires_at - created_at)::int s from relay.perm_requests where id = $1', [c.id])).rows[0].s)
  out.listNew = await t(async () => (await list(db, PH)).requests.map(r => [r.login_url, r.req_pub]))
  out.listOld = await t(async () => (await list(db, PH_OLD)).requests.length)
  out.decideOld = await t(() => decide(db, c.id, { actor: PH_OLD }))
  out.replyOld = await t(() => reply(db, c.id, { actor: PH_OLD }))
  const foreign = await mk(db, { node: OTHER, name: '外人' })
  out.replyForeign = await t(() => reply(db, foreign.id))
  out.replyBadHash = await t(() => reply(db, c.id, { hash: HASH2 }))
  out.replyStranger = await t(() => reply(db, c.id, { user: U2 }))
  out.replyOk = await t(() => reply(db, c.id))
  out.replyAgain = await t(() => reply(db, c.id, { cipher: 'C'.repeat(120) }))
  out.decided = await t(async () => { const r = await row(db, c.id); return [r.status, r.reply_cipher, r.login_url, r.req_pub] })
  out.taken = await t(async () => (await take(db)).requests.map(r => [r.cipher, r.ask_kind]))
  out.takenRow = await t(async () => { const r = await row(db, c.id); return [r.status, r.reply_cipher] })
  const d = await mk(db, { name: '丙', hash: HASH2 })
  out.result = await t(async () => { await result(db, d.id, 'cancelled'); const r = await row(db, d.id); return [r.status, r.login_url, r.req_pub] })
  const e = await mk(db, { name: '丁', hash: HASH2 })
  await db.query("update relay.perm_requests set expires_at = now() - interval '1 minute' where id = $1", [e.id])
  out.expired = await t(async () => { await list(db, PH); const r = await row(db, e.id); return [r.status, r.login_url] })
  await fill(db, 'login_code', 30)
  out.rate = await t(() => mk(db, { name: '戊', hash: HASH2 }))
  return out
})

test('還原驗證：拿掉任何一道保護，探測結果都和正版不同', { skip }, async () => {
  const good = await probe(s => s)
  assert.deepEqual(good.created, [true, ['bell-phn1a1']])
  assert.deepEqual(good.badUrl, { error: 'bad_request' })
  assert.equal(good.ttl, 240)
  assert.deepEqual(good.listNew, [[URL_OK, PUB]])
  assert.equal(good.listOld, 0)
  assert.deepEqual(good.decideOld, { error: 'not_found' })
  assert.deepEqual(good.replyOld, { error: 'not_found' })
  assert.deepEqual(good.replyForeign, { error: 'forbidden' })
  assert.deepEqual(good.replyBadHash, { error: 'hash_mismatch' })
  assert.deepEqual(good.replyStranger, { error: 'forbidden' })
  assert.equal(good.replyOk.status, 'decided')
  assert.deepEqual(good.replyAgain, { error: 'already_answered' })
  assert.deepEqual(good.decided, ['decided', CIPHER, null, null])
  assert.deepEqual(good.taken, [[CIPHER, 'login_code']])
  assert.deepEqual(good.takenRow, ['taken', null])
  assert.deepEqual(good.result, ['cancelled', null, null])
  assert.deepEqual(good.expired, ['expired', null])
  assert.deepEqual(good.rate, { error: 'rate_limited' })
  for (const [name, mutate] of Object.entries(MUTANTS)) assert.notDeepEqual(await probe(mutate), good, name)
})
