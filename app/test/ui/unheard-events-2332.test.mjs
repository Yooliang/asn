import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HUB_MIGRATED, RUST_EVENTS } from '../../ui/lib/core/rust-events.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const src = rel => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

test('#2332 事件表裡沒有「Rust 送了、前端沒人接」的事件', () => {
  assert.deepEqual(Object.entries(RUST_EVENTS).filter(([, v]) => v.listeners === 0).map(([k]) => k), [])
})

test('#2332 term-req-update：Rust 不再送（畫面待確認清單本來就每 2 秒問 term_remote_pending）', () => {
  assert.ok(!('term-req-update' in RUST_EVENTS))
  assert.ok(!src('src-tauri/src/lib/term_cmds.rs').includes('term-req-update'))
  assert.match(src('ui/pages/list/ads-terms.mjs'), /termRemoteApi\.pending\(\)/)
})

test('#2332 輸入卡住：不另外送事件，停住後的結束事件就講網路不穩', () => {
  assert.ok(!('term-view-remote-input-stalled' in RUST_EVENTS))
  for (const f of ['src-tauri/src/view/view_d_input.rs', 'src-tauri/src/view/view_d.rs', 'src-tauri/src/lib/view_poller.rs']) {
    assert.ok(!src(f).includes('STALLED_EVENT') && !src(f).includes('input-stalled'), f)
  }
  for (const f of ['src-tauri/src/view/view_d.rs', 'src-tauri/src/lib/term_view_cmds.rs']) {
    assert.match(src(f), /if (?:stalled|inputs\.remove\(&id\)) \{ "input_stalled"\.to_string\(\) \}/, `${f} 收尾時停住的要說 input_stalled`)
  }
  assert.match(src('src-tauri/src/view/view_remote.rs'), /"input_stalled" \| "input_stopped" => "網路不穩/)
  assert.match(src('ui/lib/term/term-remote-input.mjs'), /subscribe\(END_EVENT, e => \{ if \(e\?\.id === id\) finish\(e\.text/)
})

test('#2332 window-spool：只有電腦版會代收，名單收到就立刻收信', () => {
  assert.equal(RUST_EVENTS['window-spool'].platform, 'desktop')
  assert.ok(HUB_MIGRATED.includes('window-spool'))
  assert.match(src('src-tauri/src/lib/setup.rs'), /h\.emit\("window-spool", r\.spool_len\(\)\)/)
  assert.match(jsSource('ui/pages/list/list.js'), /core\.on\('window-spool', \(\) => void core\.pull\('spool'\)\)/)
  assert.ok(!jsSource('ui/pages/m/m.js').includes("'window-spool'"))
})
