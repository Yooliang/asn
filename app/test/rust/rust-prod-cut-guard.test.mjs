import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const TESTS = new URL('../', import.meta.url)
const SRC = new URL('../../src-tauri/src/', import.meta.url)
const list = (dir, ext) => fs.readdirSync(dir, { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => f.endsWith(ext)).sort()
const CUT = /\.(?:split|indexOf|search)\(\s*['"`/][^)\n]{0,12}cfg\\?\(test/
const STILL_CUT = [
  'rust/headless-acct-2856.test.mjs',
  'rust/headless-presence-2865.test.mjs',
  'rust/log-no-path-2832.test.mjs',
  'ui/android.test.mjs',
  'ui/ask-show-android-3867.test.mjs',
  'ui/cloud-invite.test.mjs',
  'ui/known-ask-guard-3166.test.mjs',
  'ui/launch-cwd.test.mjs',
  'ui/remote-input-switch.test.mjs',
  'ui/save-mark-wiring.test.mjs',
  'ui/subagents.test.mjs',
  'ui/task-manager.test.mjs',
  'ui/tasks.test.mjs',
  'ui/term-entry.test.mjs',
  'ui/tool-status.test.mjs',
  'ui/usage-compact-hot-2728.test.mjs',
]
const NOT_A_CUT = ['rust/rust-prod-cut-guard.test.mjs', 'tools/crlf-source-assert-3082.test.mjs']

test('掃 Rust 正式程式一律用 rustProd，不准從第一個測試標記切掉後半；還沒換的只准減少', () => {
  const found = list(TESTS, '.mjs').filter(f => !NOT_A_CUT.includes(f) && CUT.test(fs.readFileSync(new URL(f, TESTS), 'utf8')))
  assert.deepEqual(found.filter(f => !STILL_CUT.includes(f)), [], '改用 test/helpers/rust-source-scan.mjs 的 rustProd')
  assert.deepEqual(STILL_CUT.filter(f => !found.includes(f)), [], '已經換掉的請從 STILL_CUT 拿掉')
})

test('切法的樣子都認得出來', () => {
  for (const line of ["t.split('#[cfg(test)]')[0]", "t.split('\\n#[cfg(test)]')", "t.indexOf('#[cfg(test)]')", 't.search(/#\\[cfg\\(test\\)\\]/)', 't.split(/^\\s*#\\[cfg\\(test\\)\\]/m)']) assert.match(line, CUT)
  assert.doesNotMatch("rustProd(t)", CUT)
})

test('第一個測試標記之後的正式程式留得住，測試區塊與註解拿掉', () => {
  const sample = 'fn a() {}\n#[cfg(test)]\nfn probe() {}\n#[cfg(test)]\nmod tests {\n  const T: &str = "}";\n}\nfn after() {} // 說明\n'
  const prod = rustProd(sample)
  assert.match(prod, /fn after\(\) \{\}/)
  assert.doesNotMatch(prod, /const T|說明/)
  assert.equal(prod.split('\n').length, sample.split('\n').length)
  const kept = list(SRC, '.rs').filter(f => !isRustTestFile(f.split('/').at(-1))).filter(f => {
    const text = fs.readFileSync(new URL(f, SRC), 'utf8').replace(/\r\n/g, '\n'), at = text.indexOf('#[cfg(test)]')
    return at >= 0 && /\bfn \w+/.test(rustProd(text).slice(at + 12))
  })
  assert.ok(kept.length > 0, '真的有檔案在測試標記後面還有正式程式')
})
