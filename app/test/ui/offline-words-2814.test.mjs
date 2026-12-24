// #2814 第二張：連不上／逾時不加代號，改成兩邊各只寫一份字樣。只改一邊、或別處又自己寫比對，這裡要紅
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONNECT_FAILED, TIMED_OUT, isConnectFailed, isTimeout, isOffline } from '../../ui/lib/notice/plain-errors.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const read = f => readFileSync(f, 'utf8').replaceAll('\r\n', '\n')
const RUST = read(join(APP, 'src-tauri/src/util/err_code.rs'))
const rust = name => new RegExp(`pub const ${name}: &str = "([^"]*)";`).exec(RUST)?.[1]

test('兩邊字樣一致：只改 Rust 或只改畫面都會紅', () => {
  assert.equal(rust('CONNECT_FAILED'), CONNECT_FAILED)
  assert.equal(rust('TIMED_OUT'), TIMED_OUT)
  assert.equal(CONNECT_FAILED, '連線失敗', '舊版電腦與舊記錄用的是這個字，改它要連相容一起想')
  assert.ok(rust('CMD_TIMED_OUT').includes(TIMED_OUT))
})

test('分流照舊', () => {
  assert.deepEqual([isConnectFailed('send 連線失敗：x'), isTimeout('辨識逾時'), isTimeout('request timed out'), isOffline('timeout'), isOffline('HTTP 409')], [true, true, true, true, false])
})

const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (x.name === 'vendor' ? [] : walk(join(d, x.name))) : [join(d, x.name)]))
const offenders = (dir, ext, re, allow) => walk(join(APP, dir))
  .filter(f => ext.test(f) && !/tests?\.rs$|[\\/]tests[\\/]/.test(f))
  .map(f => [relative(APP, f).replaceAll('\\', '/'), read(f).split('#[cfg(test)]\nmod ')[0]])
  .filter(([f, t]) => !allow.includes(f) && t.split('\n').some(l => !l.trim().startsWith('//') && re.test(l)))
  .map(([f]) => f)
const WORDS = '(連線失敗|逾時|讀回應中斷)'

test('守門：Rust 別處不自己比對這些字樣，也不手寫「連線失敗」', () => {
  const matching = new RegExp(`\\b(contains|starts_with|ends_with|find|split_once|strip_prefix|strip_suffix)\\("[^"]*${WORDS}`)
  assert.deepEqual(offenders('src-tauri/src', /\.rs$/, matching, []), [])
  assert.deepEqual(offenders('src-tauri/src', /\.rs$/, /"[^"]*(連線失敗|讀回應中斷)/, ['src-tauri/src/util/err_code.rs']), [])
})

// 單獨的「逾時」（整個字串就是它，或前面接空白、佔位符）也只能寫在共用常數那一處。
// 「登入逾時」「指令逾時」這種詞組是另一句話，不算；註解（整行或行尾）不算
const LONE_TIMEOUT = /(["'`])逾時\1|["'`][^"'`]*[\s}]逾時/
const lone = { test: l => !/^\s*\*/.test(l) && LONE_TIMEOUT.test(l.replace(/\s\/\/.*$/, '')) }

test('守門：單獨的「逾時」只寫在共用常數那一處（Rust 與畫面各一）', () => {
  assert.deepEqual(offenders('src-tauri/src', /\.rs$/, lone, ['src-tauri/src/util/err_code.rs']), [])
  assert.deepEqual(offenders('ui', /\.m?js$/, lone, ['ui/lib/notice/plain-errors.mjs', 'ui/lib/i18n/catalog.mjs']), [])
})

test('守門的正規式：抓得到單獨的逾時，放過詞組與註解', () => {
  for (const hit of ['Err("逾時".into())', 'format!("{method}: 逾時")', 'new Error(`${what} 逾時`)', "x = '逾時'", 'format!("轉交給 {} 逾時（…）", t)']) assert.ok(lone.test(hit), hit)
  for (const miss of ['Err("登入逾時，請再試一次".into())', '"指令逾時"', "'請求逾時'", 'crate::err_code::TIMED_OUT', 'f("x"); // 等 逾時就收掉', ' * 傳 "x" 逾時']) assert.ok(!lone.test(miss), miss)
})

test('逾時改叫共用常數的幾處：Rust 讀額度、Claude 額度、帳號資料，畫面組句', () => {
  assert.ok(read(join(APP, 'src-tauri/src/quota/quota_readers/readers.rs')).includes('Failure::Known(Reason::TimedOut)'))
  for (const f of ['vendors/claude/claude_quota.rs', 'vendors/claude/claude_accounts/profile.rs']) {
    assert.ok(read(join(APP, 'src-tauri/src', f)).includes('crate::err_code::TIMED_OUT'), f)
  }
  assert.equal(read(join(APP, 'src-tauri/src/vendors/claude/claude_quota.rs')).split('crate::err_code::TIMED_OUT').length - 1, 2, 'claude_quota 兩處')
  assert.ok(read(join(APP, 'ui/lib/core/core.mjs')).includes('new Error(`${what} ${TIMED_OUT}`)'))
})

test('守門：畫面別處不自己比對這些字樣', () => {
  const matching = new RegExp(`/[^/\\n]*${WORDS}[^/\\n]*/[a-z]*\\.(test|exec)|\\.(match|search|split|includes|startsWith|endsWith|indexOf)\\(\\s*['"\`/][^)]*${WORDS}|new RegExp\\([^)]*${WORDS}`)
  assert.deepEqual(offenders('ui', /\.m?js$/, matching, ['ui/lib/notice/plain-errors.mjs']), [])
})
