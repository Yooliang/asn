// 電腦版上次意外關閉，開起來後通知本人一次（asn#3217）。判斷、開機順序與送出的行為由 guard/crash_notice/tests.rs 真的跑一遍來守；
// 這裡只守接線（不看排版）：開機只走 crash_notice::on_start（判定與清痕跡的順序在它裡面）、送出一定走 crash_notice::send_via 且不帶任何參數與文字。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')

test('開機只走 crash_notice::on_start：不另外直接呼叫 note_start，ASN 自己重開（--after-pid）不算意外', () => {
  const lib = code('lib.rs')
  assert.match(lib, /guard::crash_notice::on_start\([^;]*after_pid\(&args\)\.is_some\(\)/, '開機走 on_start，並帶 --after-pid 的判斷')
  assert.doesNotMatch(lib, /note_start\(/, '直接呼叫 note_start 會繞過先判定再清痕跡的順序')
  const cn = code('guard/crash_notice.rs')
  assert.match(cn, /fn on_start\([^)]*\)[^{]*\{[^}]*boot\(/, 'on_start 交給 boot')
  assert.match(cn, /INSTALLED_FILE/, '安裝程式裝完的記號有被看')
})

test('啟動後背景送一次，走唯一的送出函式；截圖模式不送', () => {
  const setup = code('lib/setup.rs')
  const at = setup.indexOf('guard::crash_notice::send_via(')
  assert.ok(at > 0, '有送出')
  assert.match(setup.slice(Math.max(0, at - 500), at), /shot\.is_none\(\)/, '截圖模式不送')
  const cn = code('guard/crash_notice.rs')
  assert.match(cn, /pub const ACTION: &str = "app_crash_notice"/)
  assert.match(cn, /relay\.api_status\(ACTION, json!\(\{\}\)\)/, '節點取自金鑰，不帶參數、不帶文字')
  for (const f of ['lib.rs', 'lib/setup.rs']) assert.doesNotMatch(code(f), /app_crash_notice/, `${f} 不另寫一份送法`)
})
