import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { srcModule } from '../helpers/rs-module.mjs'
import { scanProd } from '../helpers/owner-sign-scan.mjs'
import { scanSigningTokenPass } from '../helpers/owner-sign-pass-scan.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const repo = path.join(root, '..')
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
const rsFiles = walk(path.join(root, 'src-tauri/src')).filter(f => f.endsWith('.rs'))
const rel = f => path.relative(path.join(root, 'src-tauri/src'), f).replace(/\\/g, '/')

function backendSignedActions() {
  const out = new Set()
  const idx = read(path.join(repo, 'supabase/functions/relay/index.ts'))
  for (const line of idx.split('\n')) {
    if (!/\?\s*await signedUserId\(/.test(line)) continue
    for (const m of line.matchAll(/action === "([a-z_]+)"/g)) out.add(m[1])
  }
  const shared = path.join(repo, 'supabase/functions/_shared')
  for (const f of fs.readdirSync(shared).filter(n => n.endsWith('.ts') && !n.endsWith('_test.ts'))) {
    for (const m of read(path.join(shared, f)).matchAll(/_SIGNED_ACTIONS\s*=\s*new Set(?:<string>)?\(\[([^\]]*)\]/g)) {
      for (const a of m[1].matchAll(/"([a-z_]+)"/g)) out.add(a[1])
    }
  }
  out.delete('attach_init')
  return out
}

test('#1753 後台要本人簽章的動作清單讀得到，而且包含 launch／launchers（#380／#1753 壞過的那兩個）', () => {
  const s = backendSignedActions()
  for (const a of ['launch', 'launchers', 'acct_list', 'acct_switch', 'term_req_decide', 'perm_req_decide']) assert.ok(s.has(a), `後台清單裡有 ${a}`)
  assert.ok(s.size >= 10, `讀到 ${s.size} 個`)
})

const ALLOW = {
  defs: new Map([
    ['lib/view_backend.rs:api', 1],
    ['relay/client.rs:api', 1],
    ['relay/client.rs:api_with', 1],
    ['relay/client.rs:api_signed', 1],
    ['relay/client.rs:api_status', 1],
    ['relay/client.rs:api_inner', 1],
    ['relay/client.rs:api_resend', 1],
    ['relay/client.rs:api_bytes', 1],
    ['relay/signed_calls.rs:signed_required', 1],
    ['relay/signed_calls.rs:signed_optional', 1],
    ['view/view_d.rs:api', 1],
  ]),
  others: new Map([
    ['bridge/core/identity/inbox_self.rs:api:,>:', 4],
    ['bridge/core/identity/inbox_self.rs:api:(>,', 2],
    ['bridge/core/identity/inbox_self.rs:api:match>.', 3],
    ['inbox_mode/link.rs:api:(>:', 1],
    ['inbox_mode/link.rs:api:(>,', 1],
    ['inbox_mode.rs:api:(>:', 4],
    ['inbox_mode.rs:api:=>.', 2],
    ['inbox_mode.rs:api:{>.', 1],
    ['inbox_mode.rs:api:match>.', 1],
    ['inbox_mode.rs:api:(>,', 2],
    ['inbox_mode/limit_notice.rs:api:(>:', 2],
    ['inbox_mode/limit_notice.rs:api:(>,', 2],
    ['inbox_mode/limit_notice.rs:api:match>.', 1],
    ['inbox_mode/ops.rs:api:(>:', 2],
    ['inbox_mode/ops.rs:api:(>,', 2],
    ['inbox_mode/ops.rs:api:match>.', 1],
    ['inbox_mode.rs:api:*>,', 10],
    ['inbox_mode/once.rs:api:(>:', 3],
    ['inbox_mode/once.rs:api:(>,', 7],
    ['inbox_mode/rooms.rs:api:(>:', 2],
    ['inbox_mode/rooms.rs:api:match>.', 1],
    ['inbox_mode/rooms.rs:api:(>,', 4],
    ['inbox_mode/rooms.rs:api:=>.', 1],
    ['bridge/core/ledger_mail.rs:api:{>:', 1],
    ['cli/recv_ledger.rs:api:{>:', 1],
    ['inbox_mode/book.rs:api:,>:', 6],
    ['inbox_mode/book.rs:api:(>,', 5],
    ['inbox_mode/book.rs:api:{>,', 3],
    ['mailroom/ledger_rooms.rs:api:)>:', 1],
    ['mailroom/ledger_rooms.rs:api:.>,', 1],
    ['mailroom/ledger_rooms.rs:api:,>:', 2],
    ['mailroom/ledger_rooms.rs:api:(>,', 2],
    ['mailroom/ledger_rooms.rs:api:match>.', 1],
    ['mailroom/ledger_rooms.rs:api:(>:', 1],
    ['mailroom/ledger_rooms.rs:api:{>.', 3],
    ['mailroom/letter_post.rs:api:(>:', 2],
    ['mailroom/letter_post.rs:api:=>.', 1],
    ['mailroom/letter_post.rs:api:}>.', 2],
    ['mailroom/letter_post.rs:api:(>,', 1],
    ['lib.rs:api:{>,', 1],
    ['lib.rs:api:{>.', 1],
    ['shell/webview_watch.rs:api:,>,', 1],
    ['shell/webview_watch.rs:api:{>.', 1],
  ]),
  nonlit: new Map([
    ['bridge/core/room_msgs.rs:api:format:room_read', 1],
    ['android/android.rs:api:format:partner_note', 1],
    ['bridge/core/upstream_retry.rs:api:var:action', 1],
    ['cli/attach_cmd.rs:api:format:attach_url', 1],
    ['cli/card.rs:api:format:room_card_use', 1],
    ['cli/card_request.rs:api:format:room_card_request', 1],
    ['cli/confirm.rs:api:format:room_confirm_request', 1],
    ['cli/note_cmd.rs:api:format:partner_note', 1],
    ['cli/recv.rs:api:format:inbox_peek', 1],
    ['cli/recv.rs:api:format:ack', 1],
    ['cli/recv_ledger.rs:api:format:ack', 1],
    ['cli/room.rs:api:var:query', 1],
    ['cli/site_cmd.rs:api_status:var:action', 1],
    ['cli/usage_cmd.rs:api:var:action', 1],
    ['guard/crash_notice.rs:api_status:var:ACTION', 1],
    ['bridge/core/letter_ways.rs:api_with:var:action', 1],
    ['inbox_mode.rs:api:var:action', 1],
    ['lib/relay_cmds.rs:signed_required:var:action', 1],
    ['lib/relay_ui_cmds.rs:api:format:avatar', 1],
    ['lib/relay_ui_cmds.rs:api:format:partner_avatar', 1],
    ['lib/relay_ui_cmds.rs:api:format:partner_note', 1],
    ['lib/setup.rs:signed_optional:var:action:Some(&token)', 1],
    ['lib/view_backend.rs:signed_required:var:action', 1],
    ['mailroom/catch_up.rs:api:var:action', 1],
    ['media/attach.rs:api:format:attach_url', 1],
    ['relay/client.rs:api_with:var:action', 1],
    ['relay/inbox_calls.rs:api:format:inbox', 2],
    ['relay/inbox_calls.rs:api:format:ack', 1],
    ['relay/inbox_calls.rs:api:call:inbox_action', 1],
    ['relay/inbox_calls.rs:api:var:action', 1],
    ['relay/signed_calls.rs:api:var:action', 1],
    ['relay/signed_calls.rs:api:call:build_room_read_action', 1],
    ['relay/signed_calls.rs:signed_optional:call:build_room_read_action:token', 1],
    ['relay/signed_calls.rs:signed_required:var:action', 3],
  ]),
  signedLit: new Map([
    ['secret_remote/wire.rs:api:secret_request:Some(body)', 1],
    ['view/view_d.rs:api:term_view_report:token', 1],
    ['view/view_d.rs:api:term_view_report:t', 1],
    ['view/view_d.rs:api:term_view_start:&token', 1],
  ]),
  optionalPairs: new Map([
    ['launch/mod.rs:launch:token', 1],
    ['launch/mod.rs:launchers:token', 1],
    ['launch/mod.rs:launch_cancel:token', 1],
    ['media/attach/upload.rs:attach_init:token', 1],
    ['media/attach/upload.rs:attach_commit:None', 1],
    ['media/attach.rs:room_post:token', 1],
    ['media/attach.rs:send:token', 1],
    ['relay/signed_calls.rs:send:token', 1],
    ['relay/signed_calls.rs:room_list:token', 1],
  ]),
  confined: new Map([
    ['relay/client.rs:api_inner', 4],
    ['relay/signed_calls.rs:api_signed', 2],
  ]),
}

test('#373 #380 #381 #1753 #1812 要簽章的動作不准用沒簽章的呼叫打，簽章呼叫只准走 signed_required／signed_optional', () => {
  const sources = new Map(rsFiles.map(f => [rel(f), read(f)]))
  const { bad, testOnly } = scanProd(sources, backendSignedActions(), ALLOW)
  assert.ok(sources.size - testOnly.size >= 300, `正式碼只掃到 ${sources.size - testOnly.size} 個檔，測試檔反推可能壞了`)
  assert.ok(testOnly.size >= 50, `反推出的測試檔只有 ${testOnly.size} 個，反推可能壞了`)
  assert.deepEqual(bad, [], '這些呼叫成員角色的電腦會被後台回 403 forbidden（要改走 signed_required／signed_optional 並帶 signing_token）')
  const shared = sources.get('relay/signed_calls.rs')
  for (const action of ['launch', 'launchers', 'launch_cancel', 'room_post']) {
    assert.match(shared, new RegExp(`\\.signed_required\\s*\\(\\s*"${action}"`), `手機包裝的 ${action} 要走 signed_required，沒登入要拒絕`)
  }
})

test('#1812 守門探針：每一類降級繞法都要紅', () => {
  const signed = backendSignedActions()
  const empty = () => ({ defs: new Map(), others: new Map(), nonlit: new Map(), signedLit: new Map(), optionalPairs: new Map(), confined: new Map() })
  const scan = (src, allow = empty()) => scanProd(new Map([['probe.rs', src]]), signed, allow).bad
  const badCases = [
    'fn f(r: &R) { r.api("launch", None); }',
    'fn f(r: &R) { r.api("launch", Some(json!({ "token": 1 }))); }',
    'fn f(r: &R) { r.api("launch", None); } // token',
    'fn f(r: &R) { Relay::api(r, "launch", None); }',
    'fn f(r: &R) { Relay::api_with(r, "launch", None, t); }',
    'fn f(r: &R) { crate::relay::Relay::api(r, "launch", None); }',
    'fn f(r: &R) { r.api /* token */ ("launch", None); }',
    'fn f(r: &R) { r.api\n("launch", None); }',
    'fn f(r: &R) { r.api ( "launch" , None ); }',
    'fn f(r: &R, a: &str) { r.api(a, None); }',
    'fn f(r: &R) { r.api(r#"launch"#, None); }',
    'fn f(r: &R) { r.api(concat!("lau", "nch"), None); }',
    'fn f(r: &R) { r.api(&format!("launch&x={}", 1), None); }',
    'fn f(r: &R) { r.api_status("launch", json!({})); }',
    'fn f(r: &R) { r.api_bytes("launch", json!({}), 1, t); }',
    'fn f(r: &R) { r.api_with("launch", None, t); }',
    'fn f(r: &R) { let g = r.api; g("launch", None); }',
    'fn f(r: &R) { let g = Relay::api; }',
    'fn f(r: &R) { r.signed_optional("launch", None, None); }',
    'fn f(r: &R) { r.api_resend("launch", None, None); }',
    'fn f(r: &R) { let g = r.api_resend; }',
    'fn f(r: &R) { let g = r.signed_optional; }',
    'fn f(r: &R) { r.api_signed("launch", None, None); }',
    'fn f(r: &R) { r.api_inner("launch", None, t, None); }',
    'const S: &str = "#[cfg(test)]"; fn f(r: &R) { r.api("launch", None); }',
    '// #[cfg(test)]\nfn f(r: &R) { r.api("launch", None); }',
    '#[cfg(test)] mod tests { fn g(r: &R) { r.api("send", None); } } fn f(r: &R) { r.api("launch", None); }',
    '#[cfg(any(term_host, test))] mod m { fn g(r: &R) { r.api("launch", None); } }',
    'fn f(r: &R) { r.api::<Value>("launch", None); }',
    'use crate::relay::Relay::api as go; fn f(r: &R) { go(r, "launch", None); }',
    'fn f(r: &R) { Relay::signed_optional(r, "launch", None, None); }',
    'fn f(r: &R) { Relay::api_bytes(r, "launch", json!({}), 1, t); }',
    'fn f(r: &R) { r.api("launch&token=1", None); }',
    'fn f(r: &R) { r.api(&"launch", None); }',
    'fn f(r: &R) { r.api(&format!("{}launch", ""), None); }',
    "fn f(r: &R) { let c = '{'; r.api(\"launch\", None); }",
    '/* /* #[cfg(test)] */ */ fn f(r: &R) { r.api("launch", None); }',
    '#[cfg(test)] fn g(r: &R) { r.api("send", None); } fn f(r: &R) { r.api("launch", None); }',
    '#[cfg(not(test))] mod m { fn g(r: &R) { r.api("launch", None); } }',
    String.raw`fn f(r: &R) { r.signed_optional("\x6caunch", None, None); }`,
    String.raw`fn f(r: &R) { r.api(&format!("\u{6c}aunch&x={}", 1), None); }`,
    String.raw`fn f(r: &R) { let c = '\''; r.api("launch", None); }`,
    String.raw`fn f(r: &R) { let c = '\x27'; let d = '\u{27}'; r.api("launch", None); }`,
    "#[cfg(test)] mod t { fn g() { let c = '{'; } } fn f(r: &R) { r.api(\"launch\", None); }",
    '#[cfg(test)] mod t { fn g() { let c = "{"; } } fn f(r: &R) { r.api("launch", None); }',
    'fn g() {}\n#![cfg(test)]\nfn f(r: &R) { r.api("launch", None); }',
    'fn g(r: &R) { #![cfg(test)] r.api("launch", None); } fn f(r: &R) { r.api("launch", None); }',
    'mod m { #![cfg(test)] pub fn g(r: &R) { r.api("launch", None); } } fn f(r: &R) { r.api("launch", None); }',
    'macro_rules! m { () => { #![cfg(test)] } } fn f(r: &R) { r.api("launch", None); }',
    'fn f(r: &R) { r.api(&format!("%6caunch&x={}", 1), None); }',
    'fn f(r: &R) { r.api(&format!("launch#x={}", 1), None); }',
    String.raw`fn f(r: &R) { r.api(&format!("lau\tnch&x={}", 1), None); }`,
    'foo! { #[cfg(test)] fn g(r: &R) { r.api("launch", None); } }',
    'macro_rules! m { () => { #[cfg(test)] fn g(r: &R) { r.api("launch", None); } } }',
  ]
  for (const src of badCases) assert.ok(scan(src).length > 0, `繞法要紅：${src}`)
  for (const m of ['api', 'api_with', 'api_status', 'api_bytes']) {
    for (const a of [String.raw`"\x6caunch"`, String.raw`"\u{6c}aunch"`, '"lau\\\n    nch"']) {
      assert.ok(scan(`fn f(r: &R) { r.${m}(${a}, None); }`).length > 0, `跳脫寫法要紅：${m}(${a})`)
    }
  }
  for (const m of ['api', 'api_with', 'api_status', 'api_bytes']) {
    for (const a of ['"%6caunch"', '"launch#x"', String.raw`"lau\tnch"`, String.raw`"lau\nnch"`, String.raw`"lau\rnch"`]) {
      assert.ok(scan(`fn f(r: &R) { r.${m}(${a}, None); }`).length > 0, `傳輸層正規化寫法要紅：${m}(${a})`)
    }
  }
  const roomReadAllow = empty()
  roomReadAllow.nonlit.set('probe.rs:api:format:room_read', 1)
  assert.deepEqual(scan('fn f(r: &R) { r.api(&format!("room_read&room={}", 1), None); }', roomReadAllow), [], 'room_read 帶查詢字串的登記寫法要綠')
  const signedLitAllow = empty()
  signedLitAllow.signedLit.set('probe.rs:api:launch:token', 1)
  assert.deepEqual(scan('fn f(r: &R) { r.api("launch#x", token); }', signedLitAllow), [], 'signedLit 登記鍵用正規化後的動作')
  assert.ok(scan('fn f(r: &R) { r.api("%6caunch", None); }', signedLitAllow).length > 0, '正規化後對上登記動作、最後參數換掉要紅')
  const dupAllow = empty()
  dupAllow.optionalPairs.set('probe.rs:launch:token', 1)
  assert.ok(scan('fn f(r: &R) { r.signed_optional("launch", None, token); r.signed_optional("launch", None, token); }', dupAllow).length > 0, '同檔多加一支降級要紅')
  assert.ok(scan('fn f(r: &R) { r.signed_optional("launch", None, token); r.signed_optional("launch#x", None, token); }', dupAllow).length > 0, '正規化後同動作多加一支降級要紅')
  assert.deepEqual(scan('fn f(r: &R) { r.signed_optional("launch", None, token); }', dupAllow), [], '登記一支降級剛好一支要綠')
  assert.deepEqual(scan('fn f(r: &R) { Relay::signed_optional(r, "launch", None, token); }', dupAllow), [], '全限定寫法的 token 參數照第四個參數釘')
  for (const t of ['None', 'Some("")']) {
    assert.ok(scan(`fn f(r: &R) { r.signed_optional("launch", None, ${t}); }`, dupAllow).length > 0, `降級 token 換成 ${t} 要紅`)
    assert.ok(scan(`fn f(r: &R) { Relay::signed_optional(r, "launch", None, ${t}); }`, dupAllow).length > 0, `全限定降級 token 換成 ${t} 要紅`)
  }
  const roomReadOptionalAllow = empty()
  roomReadOptionalAllow.nonlit.set('probe.rs:signed_optional:call:build_room_read_action:token', 1)
  assert.deepEqual(scan('fn f(r: &R) { r.signed_optional(&build_room_read_action(), None, token); }', roomReadOptionalAllow), [], '非字面降級登記形狀含 token 要綠')
  assert.ok(scan('fn f(r: &R) { r.signed_optional(&build_room_read_action(), None, None); }', roomReadOptionalAllow).length > 0, '非字面降級 token 換成 None 要紅')
  const othersAllow = empty()
  othersAllow.others.set('probe.rs:api:,>:', 1)
  assert.deepEqual(scan('fn f(x: u8, api: &A) {}', othersAllow), [], '登記的非呼叫提及形狀要綠')
  assert.ok(scan('fn f(r: &R) { let g = Relay::api; }', othersAllow).length > 0, '非呼叫提及換成別名引用要紅')
  const named = scanProd(new Map([
    ['lib.rs', 'mod evil_tests;'],
    ['evil_tests.rs', 'fn f(r: &R) { r.api("launch", None); }'],
  ]), signed, empty()).bad
  assert.ok(named.length > 0, '檔名像測試檔但沒掛 cfg(test) 的正式碼要掃到')
  const declared = scanProd(new Map([
    ['lib.rs', '#[cfg(test)] mod evil_tests;'],
    ['evil_tests.rs', 'fn f(r: &R) { r.api("launch", None); }'],
  ]), signed, empty()).bad
  assert.deepEqual(declared, [], '掛 cfg(test) 宣告的測試檔不掃')
  const included = scanProd(new Map([
    ['lib.rs', '#[cfg(test)] mod tests { include!("evil.rs"); }'],
    ['evil.rs', 'fn f(r: &R) { r.api("launch", None); }'],
  ]), signed, empty()).bad
  assert.deepEqual(included, [], 'cfg(test) 區塊裡 include! 的檔不掃')
  const nestedDecl = scanProd(new Map([
    ['lib.rs', '#[cfg(test)] mod tests { mod inner; }'],
    ['tests/inner.rs', 'fn f(r: &R) { r.api("launch", None); }'],
  ]), signed, empty()).bad
  assert.deepEqual(nestedDecl, [], 'cfg(test) inline mod 裡宣告的子模組檔不掃')
  const evil = 'fn f(r: &R) { r.api("launch", None); }'
  const scanFiles = files => scanProd(new Map(Object.entries(files)), signed, empty()).bad
  const washCases = [
    ['雙重 mod 宣告', { 'lib.rs': '#[cfg(test)] mod t { #[path = "../evil.rs"] mod e; } mod p { #[path = "../evil.rs"] mod e; }', 'evil.rs': evil }],
    ['雙重 include', { 'lib.rs': '#[cfg(test)] mod t { include!("evil.rs"); } include!("evil.rs");', 'evil.rs': evil }],
    ['子樹洗白 path 指進 tests', { 'lib.rs': '#[cfg(test)] mod tests; #[path = "tests/evil.rs"] mod evil;', 'tests/mod.rs': 'pub fn h() {}', 'tests/evil.rs': evil }],
    ['子樹洗白 include 指進 tests', { 'lib.rs': '#[cfg(test)] mod tests; include!("tests/evil.rs");', 'tests/mod.rs': 'pub fn h() {}', 'tests/evil.rs': evil }],
    ['macro_rules 內假 cfg 宣告', { 'lib.rs': 'macro_rules! m { () => { #[cfg(test)] mod evil; } }', 'evil.rs': evil }],
    ['macro_rules 圓括號假 cfg 宣告', { 'lib.rs': 'macro_rules! m { () => ( #[cfg(test)] mod evil; ) }', 'evil.rs': evil }],
    ['一般巨集內 cfg 宣告不算測試證據', { 'lib.rs': 'foo! { #[cfg(test)] mod evil; }', 'evil.rs': evil }],
    ['雙重可達父模組的普通子宣告', { 'lib.rs': '#[cfg(test)] mod tests; mod p { #[path = "../tests/mod.rs"] mod m; }', 'tests/mod.rs': 'mod inner;', 'tests/inner.rs': evil }],
    ['跳脫寫法的 path 雙重宣告', { 'lib.rs': String.raw`#[cfg(test)] mod evil; #[path = "\x65vil.rs"] mod e2;`, 'evil.rs': evil }],
    ['跳脫寫法的 include 雙重宣告', { 'lib.rs': String.raw`#[cfg(test)] mod t { include!("evil.rs"); } mod p { include!("\x65vil.rs"); }`, 'evil.rs': evil }],
    ['path 指到掃描樹外', { 'lib.rs': '#[path = "../evil.rs"] mod e;' }],
    ['include 指到掃描樹外', { 'lib.rs': 'include!("../evil.rs");' }],
    ['跳脫寫法的 path 指到掃描樹外', { 'lib.rs': String.raw`#[path = "\x2e\x2e/evil.rs"] mod e;` }],
    ['跳脫寫法的 include 指到掃描樹外', { 'lib.rs': String.raw`include!("\x2e\x2e/evil.rs");` }],
    ['上層 path 指到掃描樹外的子模組', { 'lib.rs': '#[path = "../evil"] mod m { mod e; }' }],
    ['macro_rules 模板 path 指到掃描樹外', { 'lib.rs': 'macro_rules! m { () => { #[path = "../evil.rs"] mod e; } }' }],
    ['macro_rules 模板 include 指到掃描樹外', { 'lib.rs': 'macro_rules! m { () => { include!("../evil.rs"); } }' }],
  ]
  for (const [name, files] of washCases) assert.ok(scanFiles(files).length > 0, `洗白要紅：${name}`)
  const testFileCases = [
    ['cfg(test) 子樹子模組不掃', { 'lib.rs': '#[cfg(test)] mod tests;', 'tests/mod.rs': 'mod inner;', 'tests/inner.rs': evil }],
    ['正式模組的 cfg(test) 子模組不掃', { 'lib.rs': 'mod foo;', 'foo.rs': '#[cfg(test)] mod tests; pub fn h() {}', 'foo/tests.rs': evil }],
    ['雙重可達父模組的 cfg(test) 子宣告不掃', { 'lib.rs': '#[cfg(test)] mod tests; mod p { #[path = "../tests/mod.rs"] mod m; }', 'tests/mod.rs': '#[cfg(test)] mod inner;', 'tests/inner.rs': evil }],
    ['cfg(test) 的 path 指到掃描樹外不掃', { 'lib.rs': '#[cfg(test)] #[path = "../evil.rs"] mod e;' }],
    ['cfg(test) 區塊 include 指到掃描樹外不掃', { 'lib.rs': '#[cfg(test)] mod t { include!("../evil.rs"); }' }],
  ]
  for (const [name, files] of testFileCases) assert.deepEqual(scanFiles(files), [], `正常測試檔要綠：${name}`)
  const okCases = [
    'fn f(r: &R) { r.api("send", None); }',
    'fn f(r: &R) { r.signed_required("launch", None, None, "x"); }',
    '#[cfg(test)] mod tests { fn g(r: &R) { r.api("launch", None); } }',
    'fn f(r: &R) { r.api("attach_init", None); }',
    'const S: &str = "r.api(\\"launch\\")"; fn f(r: &R) { r.api("send", None); }',
    '#![cfg(test)]\nfn f(r: &R) { r.api("launch", None); }',
    '#![allow(dead_code)]\n#![cfg(test)]\nfn f(r: &R) { r.api("launch", None); }',
    'fn g(r: &R) { #![cfg(test)] r.api("launch", None); }',
    String.raw`fn f(r: &R) { r.api(r"\x6caunch", None); }`,
    String.raw`fn f(r: &R) { r.signed_required("\x6caunch", None, None, "x"); }`,
    '#[cfg(test)] foo! { fn g(r: &R) { r.api("launch", None); } }',
  ]
  for (const src of okCases) assert.deepEqual(scan(src), [], `正常寫法要綠：${src}`)
})

test('#380 #1753 開新夥伴與各電腦啟動設定都走共用簽章函式，而且 lib.rs 的命令真的把簽章交進去', () => {
  const lib = srcModule('lib.rs')
  const cmd = name => (lib.split(`async fn ${name}(`)[1] ?? '').split('\n}\n')[0]
  for (const name of ['relay_launch', 'relay_launchers']) {
    const body = cmd(name)
    assert.ok(body.length > 50, `找得到命令 ${name}`)
    assert.match(body, /account::signing_token\(&auth\)\.await/, `${name} 要先取本人簽章`)
    assert.match(body, new RegExp(`launch::${name}\\(.*token\\.as_deref\\(\\)`), `${name} 要把簽章交給 launch::${name}`)
  }
})

test('#1753 view_d 的後台介面把 token 設成必填參數；api_inner 只在 token 非空時才帶 x-asn-user 標頭', () => {
  assert.ok(read(path.join(root, 'src-tauri/src/view/view_d.rs')).includes('fn api(&self, action: &str, body: Value, token: &str)'))
  const relay = srcModule('relay.rs')
  assert.ok(relay.includes('pub const SIGN_HEADER: &str = "x-asn-user";'))
  assert.ok(relay.includes('user_token.filter(|t| !t.is_empty())') && relay.includes('req.header(SIGN_HEADER, format!("Bearer {t}"))'), '空憑證不帶標頭、有憑證帶 Bearer')
})

test('#5432 指令取了本人簽章卻沒傳下去要紅（partner_list／send_signed 傳 None 的形狀）', () => {
  const sources = new Map(rsFiles.map(f => [rel(f), read(f)]))
  const { bad, bindings } = scanSigningTokenPass(sources)
  assert.ok(bindings >= 40, `只掃到 ${bindings} 個取簽章綁定，掃描可能壞了`)
  assert.deepEqual(bad, [], '取了 signing_token 卻沒傳給呼叫端，人在視窗裡打的字會悄悄不被標成本人')
})

test('#5432 守門探針：取了簽章沒傳的每一種形狀都要紅，正常傳法要綠', () => {
  const scan = src => scanSigningTokenPass(new Map([['probe.rs', src]])).bad
  const badCases = [
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A, p: &P) { let token = account::signing_token(auth).await; r.send_signed(p, None).await; }',
    'async fn f(r: &R, auth: &A) { let tok = account::signing_token(auth).await; r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; let _ = token; r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; let _ = token.as_deref(); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; (token); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; let _ = Some(token); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; let _ = Ok(token); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; let _ = Some(&token); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; let _ = (token); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; Some(token); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; (token.as_deref()); r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; if token.is_some() {} r.partner_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let _ = account::signing_token(auth).await; r.partner_list(None).await; }',
    'async fn f(auth: &A) { account::signing_token(auth).await; }',
    'use account::signing_token as st; async fn f(r: &R, auth: &A) { let token = st(auth).await; r.partner_list(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token_checked(auth).await; if let Err(e) = &token {} r.remote_list(None).await; }',
    'async fn f(r: &R, auth: &A) { let (token, why) = match account::signing_token_checked(auth).await { Ok(t) => (Some(t), None), Err(e) => (None, Some(e)) }; r.rooms_as(None).await; }',
    'async fn f(r: &R, auth: &A) { if let Some(token) = account::signing_token(auth).await { r.run(None).await; } }',
    'async fn f(r: &R, auth: &A) { match account::signing_token(auth).await { Some(t) => r.publish(None).await, None => {} } }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.partner_list(None).await; } async fn g(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.partner_list(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.partner_list(None).await; let token = account::signing_token(auth).await; r.partner_list(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let mut token = account::signing_token(auth).await; token = None; r.partner_list(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.partner_list(None).await; r.each(|token| token.as_deref()); }',
  ]
  for (const src of badCases) assert.ok(scan(src).length > 0, `沒傳要紅：${src}`)
  const okCases = [
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.partner_list(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A, p: &P) { let token = account::signing_token(auth).await; r.send_signed(p, token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let tok = account::signing_token(auth).await; r.partner_list(tok.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token_checked(auth).await; if let Err(e) = &token {} r.remote_list(token).await; }',
    'async fn f(r: &R, auth: &A) { let (token, why) = match account::signing_token_checked(auth).await { Ok(t) => (Some(t), None), Err(e) => (None, Some(e)) }; r.rooms_as(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { if let Some(token) = account::signing_token(auth).await { r.run(Some(&token)).await; } }',
    'async fn f(r: &R, auth: &A) { let sent = match account::signing_token(auth).await { Some(t) => r.publish(&t).await, None => Err(1) }; }',
    'pub async fn signing_token(auth: &A) -> Option<String> { match signing_token_checked(auth).await { Ok(t) => Some(t), Err(e) => None } }',
    'async fn f(auth: &A) -> Result<String, E> { account::signing_token(auth).await.filter(|t| !t.is_empty()).ok_or(E) }',
    'async fn f(auth: &A) -> Result<(), E> { account::signing_token(auth).await.filter(|t| !t.is_empty()).ok_or(E)?; Ok(()) }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.send_with(|p| async move { r.send_signed(&p, token.as_deref()).await }).await; }',
    'async fn f(r: &R, auth: &A) { r.partner_list(account::signing_token(auth).await.as_deref()).await; }',
    'async fn f(auth: &A) -> Option<String> { return account::signing_token(auth).await; }',
    'async fn f(r: &R, auth: &A) { let token: Option<String> = account::signing_token(auth).await; r.partner_list(token.as_deref()).await; }',
    'async fn f(r: &R, auth: &A) { let token = account::signing_token(auth).await; r.run(Some(token)).await; }',
    'async fn f(auth: &A) -> Option<String> { let token = account::signing_token(auth).await; return Some(token); }',
    'async fn f(auth: &A) -> Option<String> { let token = account::signing_token(auth).await; (token) }',
  ]
  for (const src of okCases) assert.deepEqual(scan(src), [], `正常傳法要綠：${src}`)
})
