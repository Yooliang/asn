import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const read = p => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const lib = read('src-tauri/src/lib.rs')
const setup = read('src-tauri/src/lib/setup.rs')
const cap = read('src-tauri/src/view/ask_show_cap.rs')

test('#3867 能力名稱只在一個小檔定義，手機也會編譯它', () => {
  assert.match(lib, /#\[path = "view\/ask_show_cap\.rs"\] #\[cfg\(any\(term_host, not\(desktop\), test\)\)\]\nmod ask_show_cap;/)
  assert.equal(rustProd(cap).match(/"ask_show"/g).length, 1)
  assert.match(cap, /ASK_SHOW_CAP: &str = "ask_show"/)
  assert.doesNotMatch(read('src-tauri/src/view/perm_remote.rs'), /ASK_SHOW_CAP: &str/)
  assert.match(read('src-tauri/src/view/perm_remote.rs'), /pub use crate::ask_show_cap::\{show_caps, ASK_SHOW_CAP, ASK_SHOW_VERSION\}/)
})

test('#3867 安卓啟動時註冊 ask_show，同一個常數，條件是已登入本人，每次回報重問', () => {
  const at = setup.indexOf('#[cfg(not(desktop))]\n        {\n            let h = handle.clone();')
  assert.ok(at > 0, '找不到安卓註冊區塊')
  const block = setup.slice(at, setup.indexOf('\n        }\n', at))
  assert.match(block, /set_caps_source\(ask_show_cap::ASK_SHOW_CAP, ask_show_cap::signed_in_source\(move \|\| h\.state::<auth::AuthState>\(\)\.status\(\)\.signed_in\)\)/)
  assert.equal(setup.match(/ASK_SHOW_CAP/g).length, 1)
})

test('#3867 電腦版仍用同一個 show_caps 註冊，沒有第二份', () => {
  assert.match(read('src-tauri/src/lib/term_cmds.rs'), /set_caps_source\(perm_remote::ASK_SHOW_CAP, std::sync::Arc::new\(perm_remote::show_caps\)\)/)
  assert.match(cap, /pub fn show_caps\(\) -> Option<serde_json::Value> \{\n    show_caps_for\(true\)\n\}/)
})
