// asn#2968：畫面程序掛掉要在 ui.log 留一行。系統事件要畫面程序真的死掉才會觸發（本機與 PR 的 CI 跑不到那一步），
// 這支守接線：每個視窗都掛監看、兩個平台都接到系統事件、寫成同一種記錄。那一行的內容與去重由 webview_watch.rs 的測試守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { srcModule } from '../helpers/rs-module.mjs'

const watch = fs.readFileSync(new URL('../../src-tauri/src/shell/webview_watch.rs', import.meta.url), 'utf8')

test('畫面程序監看有接上：電腦版註冊外掛，Windows 與 Linux 各接系統事件、寫同一種記錄', () => {
  assert.match(srcModule('lib.rs'), /\.plugin\(webview_watch::plugin\(\)\)/, '外掛要註冊，名單、對話、面板每個視窗才掛得到')
  assert.match(watch, /\.on_webview_ready\(/, '每個畫面一建好就掛')
  assert.match(watch, /add_ProcessFailed\(&handler/, 'Windows：WebView2 的 ProcessFailed')
  assert.match(watch, /connect_web_process_terminated\(/, 'Linux：WebKitGTK 的 web-process-terminated')
  assert.equal(watch.match(/elog!\("\{\}", failed_line\(/g)?.length, 2, '兩個平台的事件都寫進記錄（elog! 在電腦版寫進 ui.log）')
})
