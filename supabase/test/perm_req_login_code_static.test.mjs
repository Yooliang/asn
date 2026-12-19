import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const F = '20261219180000_perm_req_login_code.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const MIG_DIR = new URL('../migrations/', import.meta.url)
const root = f => rd(fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'))
const mig = rd(fs.readFileSync(new URL(F, MIG_DIR), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const files = fs.readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort()
const read = f => rd(fs.readFileSync(new URL(f, MIG_DIR), 'utf8'))
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const outsideBodies = sql => sql.replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')

const PREVIOUS = {
  'public.asn_relay_perm_req_create': '20261215080000_perm_req_window_ask.sql',
  'public.asn_relay_perm_req_list': '20261215080000_perm_req_window_ask.sql',
  'public.asn_relay_perm_req_take': '20261215080000_perm_req_window_ask.sql',
  'public.asn_relay_perm_req_decide': '20261215080000_perm_req_window_ask.sql',
  'public.asn_relay_perm_req_expire': '20261114100000_perm_requests_full_options.sql',
  'public.asn_relay_perm_req_result': '20261114100000_perm_requests_full_options.sql',
}
const NEW_CREATE = 'public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text, text, text)'
const OLD_CREATE = 'public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text)'
const REPLY = 'public.asn_relay_perm_req_reply(text, uuid, uuid, text, text)'
const PUBLIC_SIGS = [NEW_CREATE, 'public.asn_relay_perm_req_list(text, uuid)', 'public.asn_relay_perm_req_take(text)', 'public.asn_relay_perm_req_decide(text, uuid, uuid, integer, text)', REPLY, 'public.asn_relay_perm_req_expire()', 'public.asn_relay_perm_req_result(text, uuid, text, text)']
const HELPER_SIGS = ['relay.login_code_min_cap()', 'relay.login_code_ttl()', 'relay.login_code_hourly_limit()', 'relay.login_link_ok(text)', 'relay.node_cap_at_least(text, text, integer)', 'relay.ask_show_ok(text, text)']

test('靜態：排在既有檔之後、版本號不撞、有回復檔、不含任何註釋', () => {
  assert.ok(files.includes(F))
  assert.ok(F > '20261215080000_perm_req_window_ask.sql')
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
})

test('編號：大於主線現有的所有 migration，也沒有和主線任何一支同編號', () => {
  const main = execFileSync('git', ['ls-tree', '--name-only', 'origin/main', 'supabase/migrations/'], { cwd: new URL('../../', import.meta.url), encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.sql')).map(f => f.split('/').pop())
  assert.ok(main.length > 100)
  const mine = main.includes(F) ? main.filter(f => f !== F) : main
  assert.deepEqual(mine.filter(f => f.slice(0, 14) === F.slice(0, 14)), [])
  assert.ok(mine.every(f => f < F), mine.filter(f => f >= F).join())
  const ver = files.map(f => f.slice(0, 14))
  assert.equal(new Set(ver).size, ver.length)
})

test('回復檔：六支函式逐字等於套用前最後一次的定義，而且中間沒有別的 migration 改過它們', () => {
  for (const [name, file] of Object.entries(PREVIOUS)) {
    assert.ok(files.includes(file) && file < F, file)
    assert.deepEqual(files.filter(f => f > file && f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`)), [], `${name} 套用前最後一次定義`)
    assert.equal(body(down, name), body(read(file), name), name)
  }
})

test('回復檔：先取消並清空這種請求、拿掉新函式、約束換回兩種種類、不刪表不刪欄', () => {
  const out = outsideBodies(down)
  assert.doesNotMatch(out, /drop table|drop column|truncate|delete from|alter table[^;]*add column/i)
  assert.match(out, /update relay\.perm_requests set status = case[\s\S]*login_url = null, req_pub = null, reply_cipher = null, ask_kind = null\s+where ask_kind = 'login_code';/)
  assert.ok(out.includes(`drop function if exists ${REPLY.replace('public.', 'public.')};`))
  assert.ok(out.includes(`drop function if exists ${NEW_CREATE};`))
  assert.ok(out.includes("check (ask_kind is null or ask_kind in ('window', 'login'));"))
  for (const sig of HELPER_SIGS) assert.ok(out.includes(`drop function if exists ${sig};`), sig)
  assert.ok(down.indexOf(`drop function if exists ${NEW_CREATE};`) < down.indexOf('create or replace function public.asn_relay_perm_req_create('))
  for (const sig of [OLD_CREATE, 'public.asn_relay_perm_req_list(text, uuid)', 'public.asn_relay_perm_req_take(text)', 'public.asn_relay_perm_req_decide(text, uuid, uuid, integer, text)', 'public.asn_relay_perm_req_expire()', 'public.asn_relay_perm_req_result(text, uuid, text, text)']) {
    assert.ok(down.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
})

test('授權：每支函式都是 security definer 加空 search_path；後台公開函式只給 service_role，輔助函式誰都不給', () => {
  const heads = [...mig.matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, PUBLIC_SIGS.length + HELPER_SIGS.length)
  for (const h of heads) assert.match(h, /set search_path to ''/i, h)
  for (const h of heads.filter(h => /function public\./.test(h))) assert.match(h, /security definer/i, h)
  for (const sig of [...PUBLIC_SIGS, ...HELPER_SIGS]) assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
  for (const sig of PUBLIC_SIGS) assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  const grants = mig.match(/grant [^;]*;/gi) ?? []
  assert.equal(grants.length, PUBLIC_SIGS.length)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/i)
  assert.ok(mig.includes(`drop function if exists ${OLD_CREATE};`))
  assert.deepEqual(outsideBodies(mig).match(/drop function[^;]*;/gi), [`drop function if exists ${OLD_CREATE};`])
})

test('不留內容：沒有任何例外、通知或日誌語句，函式本體也沒有把網址、公鑰、密文放進回傳的錯誤', () => {
  assert.doesNotMatch(mig, /raise\s+(notice|warning|exception|log|info|debug)/i)
  assert.doesNotMatch(mig, /pg_notify|perform pg_sleep|insert into relay\.(events|logs?)/i)
  const reply = body(mig, 'public.asn_relay_perm_req_reply')
  for (const m of reply.matchAll(/jsonb_build_object\('error', '([a-z_]+)'\)/g)) assert.ok(['forbidden', 'bad_request', 'bad_cipher', 'not_found', 'already_answered', 'hash_mismatch'].includes(m[1]), m[1])
  assert.doesNotMatch(reply, /jsonb_build_object\([^)]*(p_cipher|login_url|req_pub)/)
})

test('不留內容：約束、過期、結案、決定、回覆、領取都把網址、公鑰、密文清空（逐欄對）', () => {
  assert.ok(mig.includes("check (ask_kind is null or ask_kind in ('window', 'login', 'login_code'));"))
  const cons = mig.slice(mig.indexOf('perm_requests_login_no_content_after_pending check'), mig.indexOf('create or replace function relay.login_code_min_cap'))
  assert.match(cons, /status = 'pending' or \(login_url is null and req_pub is null\)/)
  assert.match(cons, /status = 'decided' or reply_cipher is null/)
  const fields = mig.slice(mig.indexOf('perm_requests_login_fields_check check'), mig.indexOf('perm_requests_login_no_content_after_pending'))
  assert.match(fields, /login_url is null and req_pub is null and reply_cipher is null\) or ask_kind = 'login_code'/)
  assert.match(fields, /char_length\(login_url\) between 12 and 2048/)
  assert.match(fields, /req_pub ~ '\^\[A-Za-z0-9_-\]\{43\}\$'/)
  assert.match(fields, /char_length\(reply_cipher\) between 100 and 2048/)
  const all = ['login_url = null', 'req_pub = null', 'reply_cipher = null']
  for (const name of ['public.asn_relay_perm_req_expire', 'public.asn_relay_perm_req_result']) for (const c of all) assert.ok(body(mig, name).includes(c), `${name} ${c}`)
  for (const name of ['public.asn_relay_perm_req_decide', 'public.asn_relay_perm_req_reply']) for (const c of ['login_url = null', 'req_pub = null']) assert.ok(body(mig, name).includes(c), `${name} ${c}`)
  assert.ok(body(mig, 'public.asn_relay_perm_req_take').includes("set status = 'taken', reply_cipher = null"))
  assert.match(body(mig, 'public.asn_relay_perm_req_take'), /src\.reply_cipher as cipher/)
})

test('回覆：只有本人簽章、要自己的請求且是等待回覆、請求編號與畫面雜湊對上、只收一次、密文只查格式與長度', () => {
  const r = body(mig, 'public.asn_relay_perm_req_reply')
  assert.match(r, /p_signed_user is null or not public\.asn_user_owns_node\(p_signed_user, p_actor\)/)
  assert.match(r, /not public\.asn_user_owns_node\(p_signed_user, r\.node\)/)
  assert.match(r, /r\.ask_kind is distinct from 'login_code'/)
  assert.match(r, /r\.status <> 'pending'[\s\S]*already_answered/)
  assert.match(r, /p_hash is distinct from r\.body_hash[\s\S]*hash_mismatch/)
  assert.match(r, /p_hash !~ '\^\[0-9a-f\]\{64\}\$'/)
  assert.match(r, /char_length\(p_cipher\) not between 100 and 2048 or p_cipher !~ '\^\[A-Za-z0-9_-\]\+\$'/)
  assert.match(r, /for update/)
  assert.match(r, /relay\.ask_show_ok\(p_actor, r\.ask_kind\)/)
  assert.ok(r.indexOf('bad_cipher') < r.indexOf('for update'))
  assert.ok(r.indexOf('forbidden') < r.indexOf('bad_cipher'))
})

test('能力門檻只有一份：判斷只經 node_cap_at_least，門檻、過期、上限各只寫在一個小函式裡', () => {
  assert.equal(mig.split('select 2;').length - 1, 1)
  assert.equal(mig.split("interval '4 minutes'").length - 1, 1)
  assert.equal(mig.split('select 30;').length - 1, 1)
  assert.equal(mig.split('relay.login_code_min_cap()').length - 1, 3)
  assert.equal(mig.split('relay.login_code_ttl()').length - 1, 3)
  assert.equal(mig.split('relay.login_code_hourly_limit()').length - 1, 3)
  assert.equal(mig.split("'ask_show'").length - 1, 2)
  assert.equal(mig.split("relay.node_cap_fresh(p_node, 'ask_show')").length - 1, 1)
  assert.match(body(mig, 'relay.node_cap_at_least'), /relay\.node_cap_fresh\(p_node, p_cap\)[\s\S]*>= p_min/)
  assert.match(body(mig, 'relay.ask_show_ok'), /p_kind = 'login_code' then relay\.node_cap_at_least\(p_node, 'ask_show', relay\.login_code_min_cap\(\)\)/)
  assert.match(body(mig, 'relay.ask_show_ok'), /p_kind is null then true/)
  for (const name of ['public.asn_relay_perm_req_list', 'public.asn_relay_perm_req_decide', 'public.asn_relay_perm_req_reply']) assert.match(body(mig, name), /relay\.ask_show_ok\(p_actor, r\.ask_kind\)/, name)
  assert.equal(body(mig, 'public.asn_relay_perm_req_create').split('relay.ask_show_ok(n.id, p_ask_kind)').length - 1, 2)
  assert.doesNotMatch(mig.replace(body(mig, 'relay.ask_show_ok'), ''), /node_cap_fresh\([^)]*'ask_show'\)/)
})

test('建立：只有 login_code 收網址與公鑰、其餘種類給了就拒絕；過期與每小時上限走具名常數', () => {
  const c = body(mig, 'public.asn_relay_perm_req_create')
  assert.match(c, /p_ask_kind not in \('window', 'login', 'login_code'\)/)
  assert.match(c, /p_ask_kind is distinct from 'login_code' and \(p_login_url is not null or p_req_pub is not null\)/)
  assert.match(c, /p_ask_kind = 'login_code' and \(not relay\.login_link_ok\(p_login_url\) or p_req_pub is null or p_req_pub !~ '\^\[A-Za-z0-9_-\]\{43\}\$'\)/)
  assert.match(c, /ask_kind = 'login_code' and created_at > now\(\) - interval '1 hour'\) >= relay\.login_code_hourly_limit\(\)/)
  assert.match(c, /expires_at = now\(\) \+ relay\.login_code_ttl\(\)/)
  assert.match(c, />= 60 then/)
  assert.ok(c.includes('p_login_url text default null, p_req_pub text default null)'))
})

test('網址規則：後台的官方網域與 login_domains.json 同一份，路徑只收 /oauth/authorize 與 /cai/oauth/authorize；Edge 與後台對同一批案例答案一樣', async () => {
  const D = JSON.parse(root('supabase/functions/_shared/login_domains.json'))
  const esc = d => d.replace(/\./g, '\\.')
  const HOST = `^https://(([a-z0-9-]+\\.)*(${D.suffix.map(esc).join('|')})|${D.exact.map(esc).join('|')})(:443)?`
  const sqlRule = body(mig, 'relay.login_link_ok').match(/p_link ~ '([^']+)'/)[1]
  assert.ok(sqlRule.startsWith(HOST), '官方網域要等於清單產生的規則')
  assert.equal(sqlRule.slice(HOST.length), '(/oauth/authorize|/cai/oauth/authorize)([/?#][\\x21-\\x5b\\x5d-\\x7e]*)?$')
  const ts = root('supabase/functions/_shared/perm_request.ts')
  assert.ok(ts.includes('LINK_RE.test(u)'))
  const edgeLink = new RegExp(root('supabase/functions/_shared/secret_remote.ts').match(/export const LINK_RE = \/(.*)\/;/)[1].replace(/\\\//g, '/'))
  const edgePath = new RegExp(ts.match(/const LOGIN_PATH_RE = \/(.*)\/;/)[1].replace(/\\\//g, '/'))
  assert.equal(edgePath.source, '^https:\\/\\/[^/?#]+(\\/oauth\\/authorize|\\/cai\\/oauth\\/authorize)([/?#]|$)')
  const sql = new RegExp(sqlRule)
  const edge = u => u.length >= 12 && u.length <= 2048 && edgeLink.test(u) && edgePath.test(u)
  const good = ['https://claude.ai/oauth/authorize?code=true&client_id=abc&response_type=code', 'https://claude.com/cai/oauth/authorize?code=true&state=x', 'https://claude.ai:443/oauth/authorize', 'https://console.anthropic.com/oauth/authorize/x?y=1', 'https://claude.ai/oauth/authorize#frag']
  const bad = ['https://evil.com/oauth/authorize?x=1', 'https://claude.ai.evil.com/oauth/authorize', 'https://claude.ai@evil.com/oauth/authorize', 'https://claude.ai/login', 'https://claude.ai/oauth/authorizeX', 'https://claude.ai/oauth/authorize/../../x\\y', 'http://claude.ai/oauth/authorize', 'https://claude.ai/', 'https://claude.ai:8443/oauth/authorize', 'https://claude.ai/oauth/authorize?a b', 'https://claude.ai/foo/oauth/authorize', 'https://claude.ai//oauth/authorize', '', 'https://claude.ai/cai/oauth/authorizeabc']
  for (const u of good) { assert.ok(sql.test(u), `後台應收：${u}`); assert.ok(edge(u), `Edge 應收：${u}`) }
  for (const u of bad) { assert.ok(!sql.test(u), `後台應拒：${u}`); assert.ok(!edge(u), `Edge 應拒：${u}`) }
})

test('既有的網域一致性守門不受影響：本張不含舊的網址約束名，不會讓它找錯最新規則檔', () => {
  assert.ok(!mig.includes('secret_requests_link_ck'))
})

test('Edge：新種類、新動作只有本人簽章、網頁版一律拒絕；整條路徑沒有任何 console 輸出內容', () => {
  const ts = root('supabase/functions/_shared/perm_request.ts')
  assert.match(ts, /export const ASK_KINDS = \["window", "login", "login_code"\] as const;/)
  assert.match(ts, /export const PERM_REQ_ACTIONS = new Set\(\[[^\]]*"perm_req_reply"\]\);/)
  assert.match(ts, /export const PERM_REQ_SIGNED_ACTIONS = new Set\(\[[^\]]*"perm_req_reply"\]\);/)
  assert.match(ts, /if \(action === "perm_req_reply"\) \{\n    if \(!signedUser\) return fail\("forbidden"\);/)
  assert.doesNotMatch(ts, /console\./)
  assert.equal((ts.match(/callQuiet\(/g) ?? []).length, 1)
  assert.match(ts, /\(c\.login_url \? callQuiet : call\)\(deps, "asn_relay_perm_req_create"/)
  const rpc = root('supabase/functions/_shared/rpc_call.ts')
  const logs = rpc.split('\n').filter(l => /console\./.test(l))
  assert.deepEqual(logs.map(l => l.trim()), ['console.error(fn, typeof code === "string" ? code : "error");', '} else console.error(fn, error);'])
  const web = root('supabase/functions/_shared/web_session.ts')
  assert.equal(web.split('"perm_req_reply"').length - 1, 2)
  const denied = web.slice(web.indexOf('WEB_DENIED_ACTIONS'), web.indexOf('WEB_DENIED_ACTIONS') + 3000)
  assert.ok(denied.includes('"perm_req_reply"'))
  assert.ok(!/WEB_ALLOWED_ACTIONS[^=]*=[^;]*"perm_req_reply"/.test(web))
  const term = root('supabase/functions/_shared/term_request.ts')
  assert.match(term, /already_answered: 409/)
})

test('登記：唯一出口表補了能力值 2 的判斷函式與「夥伴視窗卡在登入」那一列，四個出口都寫明', () => {
  const doc = root('docs/唯一出口.md')
  assert.ok(doc.includes('node_cap_at_least') && doc.includes('login_code_min_cap'))
  const row = doc.split('\n').find(l => l.startsWith('| 夥伴視窗卡在登入時'))
  assert.ok(row)
  for (const p of ['app/src-tauri/src/launch/claude_screen.rs', 'app/src-tauri/src/launch/term/login_send.rs', 'app/src-tauri/src/secret_remote/crypto.rs', 'supabase/functions/_shared/login_domains.json', 'supabase/test/perm_req_login_code_static.test.mjs']) {
    assert.ok(row.includes(`\`${p}\``), p)
    assert.ok(fs.existsSync(new URL(`../../${p}`, import.meta.url)), p)
  }
  assert.equal(doc.split('| 夥伴視窗卡在登入時').length - 1, 1)
})
