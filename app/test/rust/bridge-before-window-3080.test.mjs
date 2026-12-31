// 收發橋要在建主視窗之前啟動（asn#3080）：畫面引擎沒回應時主執行緒停在建視窗，啟動步驟跑不到。
// 啟動順序要整個視窗程式才跑得起來，所以讀原始碼守三件事：順序、只開一份在先、橋碰不到主視窗。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')
const rustFiles = dir => fs.readdirSync(path.join(SRC, dir), { withFileTypes: true }).flatMap(e => {
  const rel = path.posix.join(dir, e.name)
  return e.isDirectory() ? rustFiles(rel) : rel.endsWith('.rs') ? [rel] : []
})
const isTest = f => /(^|\/)tests?(\/|\.rs$)|_(tests|it)\.rs$/.test(f)
const at = (text, needle, from = 0) => {
  const i = text.indexOf(needle, from)
  assert.ok(i >= 0, `找得到 ${needle}`)
  return i
}

test('啟動順序：只開一份的檢查 → 開機接回讀存檔 → 收發橋 → 建主視窗', () => {
  const lib = code('lib.rs')
  const onlyOne = at(lib, 'std::process::exit(3)', at(lib, 'heartbeat::other_instance('))
  const resume = at(lib, 'launch::auto_resume::start(')
  const bridge = at(lib, 'setup::before_window(&bridge_mgr, is_shot);')
  assert.ok(onlyOne < bridge, '被擋下的第二個 ASN 不能先開了橋')
  assert.ok(resume < bridge, '開機接回要在橋更新開機時間之前看存檔')
  assert.ok(bridge < at(lib, 'tauri::Builder::default()'), '橋要在建主視窗之前')
})

test('收發橋開 ASN 時只在建主視窗之前那一處啟動（啟動步驟裡不再開）；截圖模式不啟動；另外只有登入後、登出沒成功時再開（#9045）', () => {
  const callers = rustFiles('.').filter(f => !isTest(f) && /\.start_if_enabled\(/.test(code(f)))
  assert.deepEqual(callers, ['accounts/account/account_logout.rs', 'lib/setup.rs'])
  const again = code('accounts/account/account_logout.rs').split(/\n    pub (?:async )?fn /).filter(f => f.includes('.start_if_enabled(')).map(f => f.slice(0, f.indexOf('(')))
  assert.deepEqual(again, ['undo_if', 'signed_in'])
  const setup = code('lib/setup.rs')
  assert.equal(setup.match(/\.start_if_enabled\(/g).length, 1)
  assert.match(setup, /fn before_window\([^)]*\) \{\s*if !is_shot \{\s*bridge_mgr\.start_if_enabled\(\);\s*\}/)
})

test('建主視窗前後各記一行', () => {
  const setup = code('lib/setup.rs')
  assert.match(setup, /bridge_mgr\.start_if_enabled\(\);\s*\}\s*elog!\("啟動：開始建主視窗"\);/)
  assert.match(setup, /elog!\("啟動：主視窗建好"\);\s*let handle = app\.handle\(\)\.clone\(\);/)
})

test('收發橋與終端這一路碰不到主視窗、不跳框、不向視窗送訊息；全域的視窗把手只有登入那一個', () => {
  const noStrings = text => text.replace(/"(?:\\.|[^"\\])*"/g, '""')
  const reaches = /\b(AppHandle|WebviewWindow|AUTH_APP|emit_auth_lost|run_on_main_thread|tauri_plugin_dialog|GetWindowTextW?|SendMessageW?|MessageBoxW?)\b|\b(wins|tray)::/
  const bad = [...rustFiles('bridge'), ...rustFiles('launch')].filter(f => !isTest(f) && reaches.test(noStrings(code(f))))
  assert.deepEqual(bad, [])
  const globals = rustFiles('.').filter(f => !isTest(f) && /\bstatic\s+\w+\s*:[^;=]*\b(AppHandle|WebviewWindow)\b/.test(code(f)))
  assert.deepEqual(globals, ['lib/app_exit.rs'])
})
