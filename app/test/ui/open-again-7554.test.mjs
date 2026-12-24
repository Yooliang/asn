import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = f => readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8')

test('#7554 再點一次圖示：後開的先交代再結束，正在跑的收到就把視窗叫出來', () => {
  assert.match(src('lib.rs'), /if let Some\(h\) = heartbeat::other_instance\([^\n]*\n\s*open_request::hand_over\(&work_dir, &std::env::args\(\)\.skip\(1\)\.collect::<Vec<_>>\(\), h\.pid\);[\s\S]{0,400}std::process::exit\(3\)/)
  assert.match(src('lib/setup.rs'), /open_request::take\(&dir\);\n\s*tauri::async_runtime::spawn\(async move \{\n\s*loop \{[\s\S]{0,400}if open_request::take\(&dir\) \{\n\s*wins::show_main\(h\.clone\(\)\);/)
  assert.match(src('mailroom/open_request.rs'), /#\[cfg\(windows\)\]\nfn let_it_come_forward\(pid: u32\) \{\n[^\n]*AllowSetForegroundWindow\(pid\)/)
})
