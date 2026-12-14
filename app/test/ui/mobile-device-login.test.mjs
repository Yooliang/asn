// 手機替電腦登入裝置碼型 CLI（#933 PR-5b 手機端）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LOGIN_TEXT, VENDORS, VENDOR_HOSTS, fetchView, requestView, safeLoginUrl, secondsLeft } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('只支援 Codex（Grok 之後才支援）', () => {
  assert.deepEqual(Object.keys(VENDORS), ['codex'])
})

test('送出的回應：已經有進行中的請求＝這筆沒建立；有 rid 才開始等', () => {
  assert.deepEqual(requestView({ already: true, kind: 'claude' }), { stage: 'done', ok: false, text: LOGIN_TEXT.already })
  assert.deepEqual(requestView({ rid: 'R', exp: 1 }), { stage: 'waiting', rid: 'R', text: LOGIN_TEXT.waiting })
  assert.equal(requestView({}).stage, 'done')
})

test('取回的回應：各種狀態對應成畫面；ready 的網址、代碼、到期要合格才顯示', () => {
  assert.deepEqual(fetchView({ state: 'waiting', status: 'pending' }), { stage: 'waiting', text: LOGIN_TEXT.waiting })
  assert.deepEqual(fetchView({ state: 'waiting', status: 'taken' }), { stage: 'waiting', text: LOGIN_TEXT.taken })
  assert.deepEqual(fetchView({ state: 'waiting', status: 'failed', detail: '這台電腦還沒有安裝 Codex，請先安裝' }), { stage: 'done', ok: false, text: '這台電腦還沒有安裝 Codex，請先安裝' })
  assert.deepEqual(fetchView({ state: 'waiting', status: 'done' }), { stage: 'done', ok: true, text: LOGIN_TEXT.doneOk })
  for (const [s, t] of [['expired', LOGIN_TEXT.expired], ['delivered', LOGIN_TEXT.delivered], ['untrusted', LOGIN_TEXT.untrusted], ['gone', LOGIN_TEXT.gone], ['bad', LOGIN_TEXT.bad], ['???', LOGIN_TEXT.bad]]) {
    assert.deepEqual(fetchView({ state: s }), { stage: 'done', ok: false, text: t }, s)
  }
  const ok = { state: 'ready', url: 'https://auth.openai.com/codex/device', code: 'ABCD-EFGH1', code_exp: 1800000600, name: '工作機' }
  assert.deepEqual(fetchView(ok), { stage: 'show', url: ok.url, code: ok.code, exp: ok.code_exp, name: '工作機' })
  for (const bad of [{ url: 'http://x' }, { code: 'AB CD' }, { code: '<b>' }, { code_exp: null }]) {
    assert.equal(fetchView({ ...ok, ...bad }).stage, 'done', JSON.stringify(bad))
  }
})

test('發出請求時回 untrusted：同一句說明', () => {
  assert.deepEqual(requestView({ state: 'untrusted' }), { stage: 'done', ok: false, text: LOGIN_TEXT.untrusted })
})

test('未確認指紋的電腦：回 untrusted，說明要先在這支手機看一次那台的終端、照畫面確認指紋', () => {
  assert.equal(LOGIN_TEXT.untrusted, '這支手機還沒有確認過這台電腦的指紋。請先在這支手機看一次那台的終端，照畫面確認指紋。')
  assert.deepEqual(fetchView({ state: 'untrusted' }), { stage: 'done', ok: false, text: LOGIN_TEXT.untrusted })
  const acct = read('../../src-tauri/src/accounts/account.rs')
  const f = acct.slice(acct.indexOf('pub async fn setup_device_fetch('), acct.indexOf('\n}\n', acct.indexOf('pub async fn setup_device_fetch(')))
  assert.match(f, /known\.peer\(&pending\.req\.t_node\)\.filter\(\|p\| p\.confirmed_at\.is_some\(\)\)/, '只認確認過的')
})

test('登入網址：只有 https、ASCII、沒有帳密、埠只能 443、主機是這一家的登入主機才給連結；其他一律當文字說明', () => {
  const ok = 'https://auth.openai.com/codex/device'
  assert.equal(safeLoginUrl(ok, 'codex'), ok)
  assert.equal(safeLoginUrl('https://auth.openai.com:443/codex/device', 'codex'), 'https://auth.openai.com:443/codex/device')
  assert.deepEqual(VENDOR_HOSTS.codex, ['auth.openai.com'])
  const bad = [
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>1</script>', 'http://auth.openai.com/x', 'ftp://auth.openai.com/x', '//auth.openai.com/x', ' https://auth.openai.com/x',
    'https://user@auth.openai.com/x', 'https://auth.openai.com@evil.example/x', 'https://auth.openai.com:8443/x', 'https://auth.openai.com:/x', 'https://auth.openai.com.evil.example/x',
    'https://evil.example/auth.openai.com', 'https://sub.auth.openai.com/x', 'https://claude.ai/x', 'https://accounts.x.ai/device', 'https://auth.openai.com/\u4e2d', 'https://auth.openai.com/a b',
    'https://auth.openai.com/a\b', 'https://auth.openai.com/\u202ex', 'https://AUTH.openai.com/x', 'https://auth.openai.com/' + 'a'.repeat(2100), '', null, undefined, 42, {},
  ]
  for (const u of bad) assert.equal(safeLoginUrl(u, 'codex'), '', String(u).slice(0, 50))
  assert.equal(safeLoginUrl(ok, 'claude'), '', '不認得的種類不收')
  assert.equal(safeLoginUrl('https://claude.ai/x'), 'https://claude.ai/x', '沒給種類只套共同規則')
  const r = { state: 'ready', url: ok, code: 'ABCD-EFGH1', code_exp: 1800000600, name: '工作機' }
  assert.equal(fetchView(r, 'codex').stage, 'show')
  for (const u of bad.filter(x => typeof x === 'string')) assert.deepEqual(fetchView({ ...r, url: u }, 'codex'), { stage: 'done', ok: false, text: LOGIN_TEXT.badUrl }, u.slice(0, 40))
  assert.deepEqual(fetchView({ state: 'bad_url' }, 'codex'), { stage: 'done', ok: false, text: '登入網址不對，沒有顯示' })
  assert.equal(LOGIN_TEXT.badUrl, '登入網址不對，沒有顯示')
})

test('登入網址：畫面的連結只綁 fetchView 驗過的網址；Rust 交出去之前也再驗一次', () => {
  const js = jsSource('ui/pages/m/m.js')
  assert.match(js, /const v = fetchView\(r, loginSt\.vendor\)/)
  assert.equal((js.match(/loginSt\.url\s*=|url: v\.url|\burl:\s*r\.url/g) ?? []).length, 1, 'loginSt.url 只從 fetchView 的結果來')
  assert.match(js, /if \(v\.stage === 'show'\) \{ Object\.assign\(loginSt, \{ stage: 'show', url: v\.url,/)
  const html = read('../../ui/pages/m/m.html')
  // 手機 WebView 不認 target=_blank：畫面不再放網址連結，改成按鈕、按下去才由 loginOpenPage 把 loginSt.url 交給 openLink
  assert.equal((html.match(/:href="loginSt\.url"/g) ?? []).length, 0)
  assert.match(js, /const loginOpenPage = async \(\) => \{\s*const url = loginSt\.url/)
  const acct = read('../../src-tauri/src/accounts/account.rs')
  const f = acct.slice(acct.indexOf('pub async fn setup_device_fetch('), acct.indexOf('\n}\n', acct.indexOf('pub async fn setup_device_fetch(')))
  assert.ok(f.indexOf('device_relay::url_ok(') > 0 && f.indexOf('"bad_url"') < f.indexOf('"state": "ready"'))
})

test('倒數用電腦簽過的代碼到期時間；過期是 0', () => {
  assert.equal(secondsLeft(1000, 900_000), 100)
  assert.equal(secondsLeft(1000, 2_000_000), 0)
  assert.equal(LOGIN_TEXT.left(125), '剩下 2 分 05 秒')
})

test('給人看的文字純繁體中文，不帶英文代碼或網址', () => {
  for (const t of Object.values(LOGIN_TEXT).map(x => (typeof x === 'function' ? x('示範電腦', '某家') : x))) {
    assert.doesNotMatch(t, /setup|login|asn_|https?:\/\//i, t)
  }
})

test('守門（授權 Rust）：取回時驗章只用本機記住的電腦公鑰，不讀後台給的公鑰；手機與電腦的指令清單都有（#3166）', () => {
  const acct = read('../../src-tauri/src/accounts/account.rs')
  const f = acct.slice(acct.indexOf('pub async fn setup_device_fetch('), acct.indexOf('\n}\n', acct.indexOf('pub async fn setup_device_fetch(')))
  assert.ok(f.includes('crate::device_id::live::known(&app.data_dir)'), '用本機記住的')
  assert.ok(!f.includes('t_sign_pub'), '不讀後台給的電腦公鑰')
  assert.ok(f.includes('pending.open(&t_pub'), '驗章用本機的那把')
  assert.ok(!/elog!|println!|eprintln!/.test(f), '取回的內容不寫 log')
  const req = acct.slice(acct.indexOf('pub async fn setup_device_request('), acct.indexOf('\n}\n', acct.indexOf('pub async fn setup_device_request(')))
  assert.match(req, /"node_setup_request"/)
  assert.match(req, /"p_node": app\.node/)
  assert.match(req, /already[\s\S]*return Ok/, 'already 時不留私鑰')
  assert.ok(req.indexOf('confirmed_at.is_some()') > 0 && req.indexOf('"state": "untrusted"') > 0, '發出請求前先查那台電腦確認過指紋')
  assert.ok(req.indexOf('confirmed_at.is_some()') < req.indexOf('new_request('), '先查再建請求（未確認的不產私鑰、不送出）')
  const lib = srcModule('lib.rs')
  const phone = lib.slice(lib.indexOf('#[cfg(not(desktop))]'), lib.indexOf('let builder = builder\n        .setup'))
  assert.ok(phone.includes('account::setup_device_request') && phone.includes('account::setup_device_fetch') && phone.includes('account::setup_device_cancel'), '手機的指令清單要有')
  const desk = lib.slice(lib.indexOf('generate_handler!['), lib.indexOf('#[cfg(not(desktop))]\n    let builder = builder.invoke_handler('))
  assert.ok(desk.includes('generate_handler!'), '找得到電腦的指令清單')
  for (const c of ['setup_device_request', 'setup_device_fetch', 'setup_device_cancel']) assert.ok(desk.includes(`account::${c}`), `電腦的指令清單要有 ${c}`)
})

test('守門（手機畫面）：代碼不給複製、不能選取；離開頁面與進背景就清；送出只在確認階段；不寫 log', () => {
  // #1763 C8b：登入顯示區的標記搬進共用元件 parts/account-action.mjs，m.html 只剩一行元件標籤把代碼與「開啟登入頁」接上
  const html = read('../../ui/pages/m/m.html')
  const part = read('../../ui/parts/account-action.mjs')
  const blk = part.slice(part.indexOf('<div class="m-dv-login"'), part.indexOf('</div>', part.indexOf('<div class="m-dv-login"')))
  assert.ok(blk.includes('{{ code }}') && blk.includes(`@click="$emit('open')"`))
  assert.ok(html.includes(':code="loginSt.code"') && html.includes('@open="loginOpenPage"'), 'm.html 把登入代碼與「開啟登入頁」接上元件')
  assert.doesNotMatch(blk, /copy|複製|clipboard/i, '沒有複製')
  assert.match(read('../../ui/themes/base/mobile.css'), /\.m-dv-code\{[^}]*user-select:none/)
  const js = jsSource('ui/pages/m/m.js')
  const sec = js.slice(js.indexOf('const loginSt = reactive('), js.indexOf('const loginClose = () => loginReset()'))
  assert.doesNotMatch(sec, /console\.|clipboard|localStorage|sessionStorage|store_save/, '網址代碼不進 log、不存')
  assert.ok(sec.includes("if (loginSt.stage !== 'confirm') return") && sec.includes('mobileSetupApi.deviceRequest(node, vendor)'), '送出只在確認階段')
  assert.match(js, /if \(document\.hidden && loginSt\.stage === 'show'\) loginEnd\(/, '進背景就清')
  assert.match(js, /setupReset\(\); loginReset\(\)/, '離開設備頁就清')
  assert.match(sec, /const loginWipe = \(\) => \{ Object\.assign\(loginSt, \{ url: '', code: '', exp: 0, left: 0 \}\) \}/)
  assert.match(sec, /const loginStop = \(\) => \{[^\n]*mobileSetupApi\.deviceCancel\(loginSt\.rid\)/, '停止時連 Rust 記著的私鑰也丟掉')
  assert.match(read('../../ui/lib/core/tauri.mjs'), /deviceCancel: rid => call\('setup_device_cancel', \{ rid \}\)/, '指令名與參數形狀在出口（#2106 ⑪）')
  assert.match(sec, /const loginReset = \(\) => \{ loginStop\(\);/)
  assert.match(sec, /const loginEnd = \(text, good = false\) => \{ loginStop\(\);/)
})

test('登入網址主機清單：JS 與 Rust（device_relay.rs）一模一樣', () => {
  const rs = read('../../src-tauri/src/device/device_relay.rs')
  const rust = {}
  for (const m of rs.matchAll(/pub const (\w+)_LOGIN_HOSTS: \[&str; \d+\] = \[([^\]]*)\];/g)) {
    rust[m[1].toLowerCase()] = [...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1]).sort()
  }
  assert.deepEqual(Object.keys(rust).sort(), ['claude', 'codex', 'grok'], '抓得到 Rust 的三份清單')
  const js = Object.fromEntries(Object.entries(VENDOR_HOSTS).map(([k, v]) => [k, [...v].sort()]))
  assert.deepEqual(Object.keys(js).sort(), Object.keys(rust).sort(), '種類相同')
  assert.deepEqual(js, rust, '主機相同')
  assert.equal(safeLoginUrl('https://accounts.x.ai/device', 'grok'), 'https://accounts.x.ai/device')
  assert.equal(safeLoginUrl('https://auth.openai.com/x', 'grok'), '')
})

test('接線（#1860）：手機設備細部頁不再有登入按鈕，只剩新電腦引導卡的「登入」開確認；確認與進度仍在詳情裡原位顯示', () => {
  const html = read('../../ui/pages/m/m.html'), js = jsSource('ui/pages/m/m.js')
  assert.ok(!html.includes('showLoginButton') && !js.includes('showLoginButton'))
  assert.ok(js.includes("else if (row.key === 'codex') loginAsk(d.key, 'codex')"), '引導卡的 Codex 登入')
})
