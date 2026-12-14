import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SRC, MIG, DOWN, MIG_FILE, DOWN_FILE, grab, code, skip, boot, ready, U1, U2, RID, PUB, SIG, PROOF, now, body, bodyV2 } from './_setup_phone_boot.mjs'

closeAtEnd()

const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const bodyOfFn = (sql, sig) => code(grab(sql, `create or replace function ${sig}(`))
const once = (s, a, b) => {
  assert.equal(s.split(a).length, 2, `只出現一次：${a}`)
  return s.replace(a, () => b)
}

const REPLACED = {
  request: { sig: 'public.asn_setup_request', prev: SRC.window, args: '(uuid, text, text, text, text, text, text, text)' },
  poll: { sig: 'public.asn_relay_setup_poll', prev: SRC.sessions, args: '(text, text)' },
  put: { sig: 'public.asn_relay_setup_code_put', prev: SRC.device, args: '(text, text, text, text, text)' },
  launchers: { sig: 'public.asn_relay_launchers', prev: SRC.online, args: '(text, uuid[], uuid)' },
}
const EDITS = {
  request: [
    ["v_device boolean := p_kind in ('codex', 'grok');", "v_device boolean := coalesce(p_kind in ('codex', 'grok'), false) or coalesce(p_kind = 'claude' and p_mode = 'relogin_phone', false);"],
    ["if p_mode is null or p_mode not in ('install', 'relogin') or (p_mode = 'relogin' and p_kind <> 'claude') then",
      "if p_mode is null or p_mode not in ('install', 'relogin', 'relogin_phone') or (p_mode in ('relogin', 'relogin_phone') and p_kind <> 'claude') then"],
    ["       or v_j ->> 'v' is distinct from 'asn-device-login-req-v1'\n",
      "       or coalesce(v_j ->> 'v', '') not in ('asn-device-login-req-v1', 'asn-device-login-req-v2')\n       or (p_mode <> 'relogin_phone' and v_j ->> 'v' = 'asn-device-login-req-v2')\n       or (v_j ->> 'v' = 'asn-device-login-req-v2' and coalesce(v_j ->> 'pair_proof', '') !~ '^[0-9a-f]{64}$')\n"],
    ["  perform pg_advisory_xact_lock(hashtext('setup_request:' || p_user::text));",
      "  if p_mode = 'relogin_phone' and not relay.node_cap_fresh(p_node, 'login_phone') then\n    return jsonb_build_object('error', 'asn_outdated');\n  end if;\n  if p_mode = 'relogin_phone' and not exists (select 1 from relay.asn_presence where node = p_node and updated_at > now() - relay.online_window() and relay.setup_relogin_phone_version_ok(version)) then\n    return jsonb_build_object('error', 'asn_outdated');\n  end if;\n  perform pg_advisory_xact_lock(hashtext('setup_request:' || p_user::text));"],
  ],
  poll: [
    ["  update relay.setup_requests set status = 'taken', updated_at = now() where node = p_node;",
      "  if v_r.mode = 'relogin_phone' and not relay.setup_relogin_phone_version_ok(p_version) then\n    return jsonb_build_object('requested', false);\n  end if;\n  update relay.setup_requests set status = 'taken', updated_at = now() where node = p_node;"],
    ["if v_r.kind not in ('codex', 'grok') then", "if v_r.kind not in ('codex', 'grok') and v_r.mode <> 'relogin_phone' then"],
  ],
  put: [["kind in ('codex', 'grok') and status = 'taken'", "(kind in ('codex', 'grok') or (kind = 'claude' and mode = 'relogin_phone')) and status = 'taken'"]],
  launchers: [["'platform', n.platform, 'launch_closed_reason', n.launch_closed_reason,\n", "'platform', n.platform, 'launch_closed_reason', n.launch_closed_reason,\n      'caps', case when n.caps_at > now() - relay.online_window() then n.caps end,\n"]],
}
const applyEdits = (text, edits) => edits.reduce((t, [a, b]) => once(t, a, b), text)

test('靜態：新檔編號在最新之後、版本號沒撞、一次只開一個交易、沒有註釋', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261212100000_')).length, 1)
  assert.ok(files.indexOf(MIG_FILE) > files.indexOf('20261211150000_usage_archive.sql'))
  for (const f of [MIG, DOWN]) {
    assert.equal(code(f), f)
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.equal((f.match(/^begin;$/gm) ?? []).length, 1)
  }
  assert.ok(fs.existsSync(new URL(`../rollback/${DOWN_FILE}`, import.meta.url)))
})

test('靜態：四支被換掉的函式與上一版只差指定的幾處；拿掉任何一處都不再相等', () => {
  for (const [name, r] of Object.entries(REPLACED)) {
    const prev = bodyOfFn(r.prev, r.sig)
    const now = bodyOfFn(MIG, r.sig)
    assert.equal(now, applyEdits(prev, EDITS[name]), name)
    EDITS[name].forEach((_, i) => assert.notEqual(now, applyEdits(prev, EDITS[name].filter((_, j) => j !== i)), `${name} 第 ${i + 1} 處改動`))
    assert.equal(squash(now.split(/as \$function\$/i)[0]), squash(prev.split(/as \$function\$/i)[0]), `${name} 簽章與屬性不變`)
  }
})

test('靜態：回復檔的四支函式與資料表約束逐字等於上一版（不計整行註釋）', () => {
  for (const [name, r] of Object.entries(REPLACED)) assert.equal(bodyOfFn(DOWN, r.sig), bodyOfFn(r.prev, r.sig), name)
  const ck = text => {
    const i = text.indexOf('alter table relay.setup_requests add constraint setup_requests_device_ck check (')
    return code(text.slice(i, text.indexOf('\n);', i) + 3))
  }
  assert.equal(ck(DOWN), ck(SRC.device))
  assert.ok(DOWN.includes("check (mode in ('install', 'relogin'));"))
  assert.ok(MIG.includes("check (mode in ('install', 'relogin', 'relogin_phone'));"))
  assert.ok(DOWN.includes("delete from relay.setup_requests where mode = 'relogin_phone';"))
  assert.ok(DOWN.indexOf("delete from relay.setup_requests where mode = 'relogin_phone';") < DOWN.indexOf('add constraint setup_requests_mode_check'))
  for (const s of ['drop function if exists public.asn_device_key_get(uuid, text);', 'drop function if exists public.asn_relay_set_node_caps(text, jsonb);',
    'drop function if exists relay.node_cap_fresh(text, text);', 'drop function if exists relay.setup_relogin_phone_version_ok(text);',
    'alter table relay.nodes drop column if exists caps_at;', 'alter table relay.nodes drop column if exists caps;']) assert.ok(DOWN.includes(s), s)
  assert.ok(DOWN.indexOf('drop function if exists relay.node_cap_fresh') > DOWN.indexOf('create or replace function public.asn_setup_request('), '先換回函式、再 drop 它用到的小函式')
})

test('靜態：新函式 security definer、search_path 為空、只授權 service_role；被換掉的函式權限照舊重發', () => {
  for (const f of [MIG, DOWN]) {
    for (const r of Object.values(REPLACED)) {
      assert.ok(f.includes(`revoke all on function ${r.sig}${r.args} from public, anon, authenticated;`), r.sig)
      assert.ok(f.includes(`grant execute on function ${r.sig}${r.args} to service_role;`), r.sig)
    }
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
  }
  for (const [sig, args] of [['public.asn_relay_set_node_caps', '(text, jsonb)'], ['public.asn_device_key_get', '(uuid, text)']]) {
    assert.ok(MIG.includes(`revoke all on function ${sig}${args} from public, anon, authenticated;`), sig)
    assert.ok(MIG.includes(`grant execute on function ${sig}${args} to service_role;`), sig)
    const head = bodyOfFn(MIG, sig)
    assert.match(head.slice(0, head.search(/as \$function\$/i)), /security definer\s+set search_path to ''/i, sig)
  }
  for (const sig of ['relay.setup_relogin_phone_version_ok(text)', 'relay.node_cap_fresh(text, text)']) assert.ok(MIG.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
})

test('靜態：原檔的新模式最低版本是 9999.0.0（還不交），後台只存、只轉交', () => {
  const fn = grab(MIG, 'create or replace function relay.setup_relogin_phone_version_ok(')
  assert.match(fn, />= array\[9999, 0, 0\]/)
  assert.doesNotMatch(MIG, /ed25519|verify|pgcrypto|digest\(/i)
})

const insertRow = (h, mode, kind = 'claude', full = true) => h.db.query(
  `insert into relay.setup_requests (node, requested_by, kind, status, requested_at, updated_at, mode, rid, req_payload, req_sig, req_p_node, expires_at)
   values ('PC', $1, $2, 'pending', now(), now(), $3, $4, $5, $6, $7, $8)`,
  [U1, kind, mode, full ? RID : null, full ? '{}' : null, full ? SIG : null, full ? 'PH' : null, full ? new Date(Date.now() + 600000) : null])

test('實跑：模式約束只多收 relogin_phone；帶簽章欄的列只有 codex、grok 與 claude 的新模式', { skip }, async () => {
  const mig = await ready('mig')
  await insertRow(mig, 'relogin_phone')
  await mig.db.query("delete from relay.setup_requests")
  await assert.rejects(insertRow(mig, 'other', 'claude', false), /setup_requests_mode_check/)
  await assert.rejects(insertRow(mig, 'relogin', 'claude', true), /setup_requests_device_ck/)
  await assert.rejects(insertRow(mig, 'relogin_phone', 'claude', false), /setup_requests_device_ck/)
  await assert.rejects(insertRow(mig, 'install', 'claude', true), /setup_requests_device_ck/)
  await insertRow(mig, 'install', 'codex', true)
  const prev = await ready('prev')
  await assert.rejects(insertRow(prev, 'relogin_phone', 'claude', false), /setup_requests_mode_check/)
  await assert.rejects(insertRow(prev, 'relogin_phone'), /setup_requests_device_ck/)
})

test('實跑：寫入能力只收白名單、只寫自己的有效節點、帶時間；新鮮度過了就當沒有', { skip }, async () => {
  const h = await ready('mig', { caps: null })
  assert.equal((await h.q("select caps, caps_at from relay.nodes where id = 'PC'"))[0].caps, null)
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', { login_phone: 1 }]), { ok: true })
  const row = (await h.q("select caps, caps_at is not null as at from relay.nodes where id = 'PC'"))[0]
  assert.deepEqual(row, { caps: { login_phone: 1 }, at: true })
  for (const bad of [null, [1], 'x', 1, { other: 1 }, { login_phone: 0 }, { login_phone: 100 }, { login_phone: 1.5 }, { login_phone: '1' }, { login_phone: true }, { login_phone: 1, other: 2 }]) {
    assert.deepEqual(await h.call('asn_relay_set_node_caps', ['PC', JSON.stringify(bad)]), { error: 'bad_request' }, JSON.stringify(bad))
  }
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['NOPE', { login_phone: 1 }]), { error: 'not_found' })
  await h.node('GONE', { status: 'left' })
  assert.deepEqual(await h.call('asn_relay_set_node_caps', ['GONE', { login_phone: 1 }]), { error: 'not_found' })
  assert.equal((await h.q("select caps from relay.nodes where id = 'PH'"))[0].caps, null, '別的節點不受影響')
  assert.equal((await h.q("select relay.node_cap_fresh('PC', 'login_phone') r"))[0].r, true)
  assert.equal((await h.q("select relay.node_cap_fresh('PC', 'other') r"))[0].r, false)
  await h.db.query("update relay.nodes set caps_at = now() - interval '4 minutes' where id = 'PC'")
  assert.equal((await h.q("select relay.node_cap_fresh('PC', 'login_phone') r"))[0].r, false, '超過在線窗')
  await h.db.query("update relay.nodes set caps_at = now() - interval '2 minutes' where id = 'PC'")
  assert.equal((await h.q("select relay.node_cap_fresh('PC', 'login_phone') r"))[0].r, true, '在線窗內')
  await h.db.query("update relay.nodes set caps_at = null where id = 'PC'")
  assert.equal((await h.q("select relay.node_cap_fresh('PC', 'login_phone') r"))[0].r, false)
})

test('實跑：原檔的版本下限是 9999.0.0——能力新鮮、簽章齊全，版本低於下限仍然 asn_outdated', { skip }, async () => {
  const h = await ready('mig', { version: '0.3.9' })
  assert.deepEqual(await h.req({ payload: bodyV2() }), { error: 'asn_outdated' })
  assert.equal((await h.q('select count(*)::int n from relay.setup_requests'))[0].n, 0, '不建立請求')
  assert.deepEqual((await h.q("select relay.setup_relogin_phone_version_ok('9999.0.0') a, relay.setup_relogin_phone_version_ok('9998.9.9') b, relay.setup_relogin_phone_version_ok('0.2.99') c, relay.setup_relogin_phone_version_ok('x') d"))[0], { a: true, b: false, c: false, d: false })
  const top = await ready('mig', { version: '9999.0.0' })
  assert.deepEqual(await top.req(), { ok: true, already: false, state: 'pending' })
})

test('實跑：開了版本下限之後的新模式規則（簽章欄、本文版本、證明格式、能力、離線、別人的節點）', { skip }, async () => {
  const fresh = async (o = {}) => { const h = await ready('mig', o); await h.openGate(); return h }
  const h = await fresh()
  const bad = [{ payload: null }, { sig: null }, { p_node: null }, { sig: 'x' }, { payload: '不是 JSON' }, { payload: '[1]' }, { payload: body({ v: 'other' }) }, { payload: body({ v: 'asn-device-login-req-v3' }) },
    { payload: body({ t_node: 'X' }) }, { payload: body({ p_node: 'X' }) }, { payload: body({ vendor: 'codex' }) }, { payload: body({ rid: 'short' }) }, { payload: body({ p_eph_pub: 'x' }) },
    { payload: body({ exp: now() - 5 }) }, { payload: body({ exp: now() + 2000 }) }, { payload: 'x'.repeat(1025) },
    { payload: bodyV2({ pair_proof: undefined }) }, { payload: bodyV2({ pair_proof: 'AB'.repeat(32) }) }, { payload: bodyV2({ pair_proof: 'ab'.repeat(31) }) }, { payload: bodyV2({ pair_proof: 'ab'.repeat(33) }) },
    { kind: 'codex' }, { kind: 'agy' }]
  for (const b of bad) assert.equal((await h.req(b)).error, 'bad_request', JSON.stringify(b).slice(0, 90))
  assert.deepEqual(await h.req({ payload: bodyV2() }), { ok: true, already: false, state: 'pending' })
  assert.deepEqual(await h.req({ payload: bodyV2({ rid: 'Z'.repeat(22) }) }), { ok: true, already: true, state: 'pending', kind: 'claude', mode: 'relogin_phone' })
  const own = await fresh()
  assert.deepEqual(await own.req({ payload: body() }), { ok: true, already: false, state: 'pending' })
  assert.equal((await own.q("select mode, kind, rid from relay.setup_requests"))[0].mode, 'relogin_phone')
  const other = await fresh()
  assert.deepEqual(await other.req({ user: U2 }), { error: 'not_found' })
  await other.node('PH2', { owner: U2, key: 'O'.repeat(43) })
  assert.equal((await other.req({ p_node: 'PH2', payload: body({ p_node: 'PH2' }) })).error, 'bad_request')
  const nocaps = await fresh({ caps: null })
  assert.deepEqual(await nocaps.req(), { error: 'asn_outdated' })
  const stale = await fresh({ capsAge: 600 })
  assert.deepEqual(await stale.req(), { error: 'asn_outdated' })
  const off = await fresh()
  await off.db.query("update relay.asn_presence set updated_at = now() - interval '10 minutes'")
  assert.deepEqual(await off.req(), { error: 'asn_offline' })
  const old = await fresh({ version: '0.2.40' })
  await old.db.query("update relay.asn_presence set version = '0.2.40'")
  assert.equal((await old.req()).state, 'pending', '下限已開之後，夠新的版本就能收')
  const rate = await fresh()
  assert.deepEqual(await rate.req(), { ok: true, already: false, state: 'pending' })
  await rate.db.query("update relay.setup_requests set status = 'failed', updated_at = now()")
  assert.deepEqual(await rate.req({ payload: body({ rid: 'Y'.repeat(22) }) }), { error: 'rate_limited' })
  await rate.db.query("update relay.setup_requests set updated_at = now() - interval '2 minutes'")
  await rate.db.query("insert into relay.account_events(user_id, event, node) select $1, 'setup_requested', 'PC' from generate_series(1, 6)", [U1])
  assert.deepEqual(await rate.req({ payload: body({ rid: 'X'.repeat(22) }) }), { error: 'rate_limited' }, '每人每小時 6 次')
})

test('實跑：新模式只對 claude，舊模式帶簽章欄與 v2 本文仍然 bad_request，codex 的本文版本仍只收 v1', { skip }, async () => {
  const h = await ready('mig')
  await h.openGate()
  for (const mode of ['install', 'relogin']) assert.equal((await h.req({ mode })).error, 'bad_request', `claude ${mode} 帶簽章欄`)
  assert.equal((await h.req({ kind: 'codex', mode: 'relogin_phone' })).error, 'bad_request')
  assert.equal((await h.req({ kind: 'codex', mode: 'install', payload: bodyV2({ vendor: 'codex' }) })).error, 'bad_request', 'codex 不收 v2')
  assert.equal((await h.req({ kind: 'grok', mode: 'install', payload: bodyV2({ vendor: 'grok' }) })).error, 'bad_request', 'grok 不收 v2')
})

test('實跑：取請求只在版本夠新時才交，不夠新的留著不標失敗；交出去的帶全部六個欄位', { skip }, async () => {
  const h = await ready('mig')
  await h.openGate()
  await h.db.query("update relay.asn_presence set version = '0.2.40'")
  assert.equal((await h.req({ payload: bodyV2() })).state, 'pending')
  const row = (await h.q("select * from relay.setup_requests"))[0]
  assert.equal(row.mode, 'relogin_phone')
  await h.openGate()
  await h.db.query(`create or replace function relay.setup_relogin_phone_version_ok(p_version text) returns boolean language sql immutable set search_path to '' as $$ select false $$`)
  assert.deepEqual(await h.poll('PC', '0.2.40'), { requested: false })
  assert.equal((await h.q("select status from relay.setup_requests"))[0].status, 'pending', '留著等夠新的視窗，不標失敗')
  await h.openGate()
  const p = await h.poll('PC', '0.2.40')
  assert.deepEqual(Object.keys(p).sort(), ['expires_at', 'kind', 'mode', 'p_node', 'p_sign_pub', 'payload', 'requested', 'requested_by', 'rid', 'sig'])
  assert.equal(p.mode, 'relogin_phone'); assert.equal(p.kind, 'claude'); assert.equal(p.rid, RID); assert.equal(p.sig, SIG)
  assert.equal(p.p_node, 'PH'); assert.equal(p.p_sign_pub, 'P'.repeat(43)); assert.equal(p.requested_by, U1)
  assert.equal(JSON.parse(p.payload).pair_proof, PROOF)
  assert.deepEqual(await h.poll('PC', '0.2.40'), { requested: false }, '已被取走就不再交')
})

test('實跑：原檔的版本下限在 9999 時，任何現有版本的客戶端都取不到新模式的請求', { skip }, async () => {
  const h = await ready('mig')
  await h.db.query(`insert into relay.setup_requests (node, requested_by, kind, status, requested_at, updated_at, mode, rid, req_payload, req_sig, req_p_node, expires_at)
    values ('PC', $1, 'claude', 'pending', now(), now(), 'relogin_phone', $2, $3, $4, 'PH', now() + interval '10 minutes')`, [U1, RID, bodyV2(), SIG])
  for (const v of ['0.2.2', '0.2.27', '0.3.9', '1.0.0', '9998.99.999999']) assert.deepEqual(await h.poll('PC', v), { requested: false }, v)
  assert.equal((await h.q("select status from relay.setup_requests"))[0].status, 'pending')
  assert.equal((await h.poll('PC', '9999.0.0')).requested, true)
})

test('實跑：放回密文——新模式放得進去、第二次 not_found、別的節點與舊 claude 模式 not_found；手機取得回', { skip }, async () => {
  const h = await ready('mig')
  await h.openGate()
  await h.req({ payload: bodyV2() })
  assert.deepEqual(await h.put(), { error: 'not_found' }, '還沒被取走')
  await h.poll()
  assert.deepEqual(await h.put({ node: 'PH' }), { error: 'not_found' }, '別的節點')
  assert.deepEqual(await h.put({ rid: 'Q'.repeat(22) }), { error: 'not_found' })
  assert.deepEqual(await h.put(), { ok: true })
  assert.deepEqual(await h.put(), { error: 'not_found' }, '只放一次')
  const fetched = (await h.q('select public.asn_setup_code_fetch($1, $2) r', [U1, RID]))[0].r
  assert.equal(fetched.t_node, 'PC')
  assert.equal(fetched.cipher.length, 200)
  assert.deepEqual((await h.q('select public.asn_setup_code_fetch($1, $2) r', [U2, RID]))[0].r, { error: 'not_found' }, '別人取不到')
  const old = await ready('mig')
  await old.db.query(`insert into relay.setup_requests (node, requested_by, kind, status, requested_at, updated_at, mode, rid, req_payload, req_sig, req_p_node, expires_at)
    values ('PC', $1, 'claude', 'taken', now(), now(), 'relogin_phone', $2, $3, $4, 'PH', now() + interval '10 minutes')`, [U1, RID, bodyV2(), SIG])
  await old.db.query("update relay.setup_requests set mode = 'relogin', rid = null, req_payload = null, req_sig = null, req_p_node = null, expires_at = null")
  assert.deepEqual(await old.put(), { error: 'not_found' }, 'claude 的舊模式依舊放不進去')
})

test('實跑：名單多回 caps，新鮮才回，其餘欄位與上一版相同', { skip }, async () => {
  const mig = await ready('mig')
  const prev = await ready('prev')
  for (const h of [mig, prev]) await h.db.query("update relay.nodes set platform = 'linux' where id = 'PC'")
  const ask = h => h.q('select public.asn_relay_launchers($1, null, $2) r', ['PC', U1]).then(r => r[0].r)
  const a = await ask(mig), b = await ask(prev)
  const strip = m => m.map(({ caps, ...rest }) => rest)
  assert.deepEqual(strip(a.machines), strip(b.machines))
  assert.deepEqual(a.launches, b.launches)
  assert.equal(b.machines.some(m => 'caps' in m), false, '上一版沒有這個欄位')
  const pc = a.machines.find(m => m.node === 'PC')
  assert.deepEqual(pc.caps, { login_phone: 1 })
  await mig.db.query("update relay.nodes set caps_at = now() - interval '10 minutes' where id = 'PC'")
  assert.equal((await ask(mig)).machines.find(m => m.node === 'PC').caps, null, '過期不回')
  assert.equal(a.machines.find(m => m.node === 'PH').caps, null, '沒報過的是 null')
})

test('實跑：讀公鑰只有本人的節點讀得到，只回公鑰；別人的、不存在的、已離開的、空參數都是 forbidden', { skip }, async () => {
  const h = await ready('mig')
  assert.deepEqual(await h.call('asn_device_key_get', [U1, 'PC']), { sign_pub: 'T'.repeat(43) })
  assert.deepEqual(Object.keys(await h.call('asn_device_key_get', [U1, 'PH'])), ['sign_pub'])
  assert.deepEqual(await h.call('asn_device_key_get', [U2, 'PC']), { error: 'forbidden' })
  assert.deepEqual(await h.call('asn_device_key_get', [U1, 'NOPE']), { error: 'forbidden' })
  await h.node('GONE', { status: 'left', key: 'G'.repeat(43) })
  assert.deepEqual(await h.call('asn_device_key_get', [U1, 'GONE']), { error: 'forbidden' })
  await h.node('NOKEY')
  assert.deepEqual(await h.call('asn_device_key_get', [U1, 'NOKEY']), { error: 'no_key' })
  assert.deepEqual((await h.q('select public.asn_device_key_get(null, $1) r', ['PC']))[0].r, { error: 'forbidden' })
  assert.deepEqual((await h.q('select public.asn_device_key_get($1, null) r', [U1]))[0].r, { error: 'forbidden' })
})

const scenario = async h => {
  const out = []
  const norm = v => JSON.parse(JSON.stringify(v, (k, x) => (k === 'expires_at' ? 'T' : x)).replace(/\\"exp\\":\d+/g, '\\"exp\\":0'))
  const log = async (label, f) => { try { out.push([label, norm(await f())]) } catch (e) { out.push([label, `error ${e.message}`]) } }
  await h.node('OLD', { version: '0.2.2' })
  await h.node('PH', { platform: 'linux', key: 'P'.repeat(43) })
  await h.node('OLD2', { version: '0.2.2' })
  await h.node('RL', { version: '0.2.27' })
  await h.node('CX', { version: '9999.0.0', key: 'X'.repeat(43) })
  await h.node('GK', { version: '9999.0.0', key: 'K'.repeat(43) })
  const send = (node, kind, mode, o = {}) => h.q('select public.asn_setup_request(p_user => $1, p_node => $2, p_kind => $3, p_payload => $4, p_sig => $5, p_p_node => $6, p_mode => $7) r',
    [U1, node, kind, o.payload ?? null, o.sig ?? null, o.p_node ?? null, mode]).then(r => r[0].r)
  const dev = (node, vendor, rid) => ({ payload: body({ t_node: node, vendor, rid }), sig: SIG, p_node: 'PH' })
  await log('老路 install', () => send('OLD', 'claude', 'install'))
  await log('老路 install again', () => send('OLD', 'claude', 'install'))
  await log('老路 poll 舊版', () => h.poll('OLD', '0.2.2'))
  await log('relogin', () => send('RL', 'claude', 'relogin'))
  await log('relogin poll 太舊', () => h.poll('RL', '0.2.26'))
  await log('relogin status', () => h.q("select status, detail from relay.setup_requests where node = 'RL'"))
  await log('codex', () => send('CX', 'codex', 'install', dev('CX', 'codex', 'C'.repeat(22))))
  await log('codex already', () => send('CX', 'codex', 'install', dev('CX', 'codex', 'D'.repeat(22))))
  await log('codex poll', () => h.poll('CX', '9999.0.0'))
  await log('codex put early', () => h.put({ node: 'CX', rid: 'C'.repeat(22) }))
  await log('codex fetch', () => h.q('select public.asn_setup_code_fetch($1, $2) r', [U1, 'C'.repeat(22)]).then(r => r[0].r))
  await log('grok', () => send('GK', 'grok', 'install', dev('GK', 'grok', 'G'.repeat(22))))
  await log('grok poll', () => h.poll('GK', '9999.0.0'))
  await log('grok put', () => h.put({ node: 'GK', rid: 'G'.repeat(22) }))
  await log('grok put twice', () => h.put({ node: 'GK', rid: 'G'.repeat(22) }))
  await log('其他種類 poll 舊版', () => h.poll('GK', '0.2.2'))
  for (const [label, args] of [['agy 帶本文', ['OLD', 'agy', 'install', dev('OLD', 'agy', 'E'.repeat(22))]], ['未知模式', ['OLD', 'claude', 'update']], ['relogin 帶簽章', ['OLD', 'claude', 'relogin', dev('OLD', 'claude', 'F'.repeat(22))]],
    ['codex 缺本文', ['CX', 'codex', 'install']], ['install 帶本文', ['OLD', 'claude', 'install', dev('OLD', 'claude', 'H'.repeat(22))]], ['別人', ['NOPE', 'claude', 'install']]]) await log(label, () => send(...args))
  await log('舊 Edge 兩參數形狀', () => h.q('select public.asn_setup_request(p_user => $1, p_node => $2) r', [U1, 'OLD2']).then(r => r[0].r))
  await log('名單', async () => {
    await h.db.query("update relay.nodes set platform = 'linux' where id in ('OLD', 'RL')")
    const r = (await h.q('select public.asn_relay_launchers($1, null, $2) r', ['OLD', U1]))[0].r
    return r.machines.map(({ caps, ...rest }) => rest)
  })
  return out
}

test('實跑：相容矩陣——舊客戶端的呼叫形狀（安裝、重新登入、Codex、Grok）在新舊後台結果逐項相同', { skip }, async () => {
  const prev = await scenario(await boot('prev'))
  const mig = await scenario(await boot('mig'))
  assert.ok(prev.length > 20)
  assert.deepEqual(mig, prev)
  assert.deepEqual(await scenario(await boot('gate')), prev)
  assert.ok(prev.some(([l, v]) => l === 'codex poll' && v.rid), '劇本真的走到有簽章欄的路')
})

test('實跑：回復檔——函式行為換回上一版、新東西全部消失、新模式的列清掉；套用可重跑', { skip }, async () => {
  const prev = await scenario(await boot('prev'))
  const down = await scenario(await boot('down'))
  assert.deepEqual(down, prev)
  const h = await ready('mig')
  await h.openGate()
  await h.req({ payload: bodyV2() })
  await h.db.exec(DOWN)
  assert.equal((await h.q("select count(*)::int n from relay.setup_requests where mode = 'relogin_phone'"))[0].n, 0)
  assert.equal((await h.q("select count(*)::int n from information_schema.columns where table_schema = 'relay' and table_name = 'nodes' and column_name in ('caps', 'caps_at')"))[0].n, 0)
  const gone = await h.q("select proname from pg_proc where proname in ('asn_device_key_get', 'asn_relay_set_node_caps', 'node_cap_fresh', 'setup_relogin_phone_version_ok')")
  assert.deepEqual(gone, [])
  await assert.rejects(h.db.query("insert into relay.setup_requests (node, requested_by, kind, status, mode) values ('X', $1, 'claude', 'pending', 'relogin_phone')", [U1]), /setup_requests_mode_check/)
  await h.db.exec(MIG)
  await h.db.exec(MIG)
  assert.deepEqual(await h.call('asn_device_key_get', [U1, 'PC']), { sign_pub: 'T'.repeat(43) })
})

test('實跑：權限——網頁、匿名、登入者都不能直接呼叫新函式與被換掉的函式，只有 service_role 能', { skip }, async () => {
  const h = await ready('mig')
  const sigs = ['public.asn_relay_set_node_caps(text, jsonb)', 'public.asn_device_key_get(uuid, text)', 'public.asn_setup_request(uuid, text, text, text, text, text, text, text)',
    'public.asn_relay_setup_poll(text, text)', 'public.asn_relay_setup_code_put(text, text, text, text, text)', 'public.asn_relay_launchers(text, uuid[], uuid)']
  for (const s of sigs) {
    for (const role of ['anon', 'authenticated']) assert.equal((await h.q(`select has_function_privilege('${role}', '${s}', 'execute') r`))[0].r, false, `${role} ${s}`)
    assert.equal((await h.q(`select has_function_privilege('service_role', '${s}', 'execute') r`))[0].r, true, s)
  }
})
