// 電腦版上次意外關閉，開起來後通知本人一次（asn#3217）。判斷與送出的行為由 guard/crash_notice/tests.rs 守；
// 這裡守接線：判定一定在 note_start 清掉痕跡之前，送出一定走 crash_notice::send_via，且不帶任何參數與文字。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')

test('開機時先判上次是不是意外結束，再清痕跡（note_start）', () => {
  const lib = code('lib.rs')
  const mark = lib.indexOf('guard::crash_notice::mark_on_start(')
  const start = lib.indexOf('guard::note_start(')
  assert.ok(mark > 0 && start > 0, '兩個呼叫都在')
  assert.ok(mark < start, '判定要在 note_start 之前，不然心跳檔已被蓋掉')
  assert.match(lib, /mark_on_start\([^\n]*after_pid\(&args\)\.is_some\(\)/, 'ASN 自己重開（--after-pid）不算意外')
  assert.match(code('guard/crash_notice.rs'), /mark_if_crashed\([^\n]*installing_now\(\)/, '安裝程式動的手不算意外')
})

test('啟動後背景送一次，走唯一的送出函式；截圖模式不送', () => {
  const setup = code('lib/setup.rs')
  assert.match(setup, /shot\.is_none\(\)\) \{[^}]*guard::crash_notice::send_via\(/s)
  const cn = code('guard/crash_notice.rs')
  assert.match(cn, /pub const ACTION: &str = "app_crash_notice"/)
  assert.match(cn, /relay\.api_status\(ACTION, json!\(\{\}\)\)/, '節點取自金鑰，不帶參數、不帶文字')
  for (const f of ['lib.rs', 'lib/setup.rs']) assert.doesNotMatch(code(f), /app_crash_notice/, `${f} 不另寫一份送法`)
})
