// 電腦版上次意外關閉，開起來後通知本人一次（asn#3217）。判斷、開機順序與送出的行為由 guard/crash_notice/tests.rs 真的跑一遍來守；
// 這裡只守接線（不看排版）：開機只走 crash_notice::on_start（判定與清痕跡的順序在它裡面）、送出一定走 crash_notice::send_via 且不帶任何參數與文字。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')

// 取出 `fn name(...) ... { ... }` 的函式本體（用大括號配對，不依賴簽名長相；字串裡的 {e} 這類成對大括號不影響）
function fnBody(src, name) {
  const at = src.search(new RegExp(`fn ${name}\\(`))
  assert.ok(at >= 0, `找不到 fn ${name}`)
  const open = src.indexOf('{', at)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
  }
  assert.fail(`fn ${name} 的大括號沒有配成對`)
}

test('開機只走 crash_notice::on_start：不另外直接呼叫 note_start，ASN 自己重開（--after-pid）不算意外', () => {
  const lib = code('lib.rs')
  assert.match(lib, /guard::crash_notice::on_start\([^;]*after_pid\(&args\)\.is_some\(\)/, '開機走 on_start，並帶 --after-pid 的判斷')
  assert.doesNotMatch(lib, /note_start\(/, '直接呼叫 note_start 會繞過先判定再清痕跡的順序')
  const cn = code('guard/crash_notice.rs')
  assert.match(fnBody(cn, 'on_start'), /\bboot\(/, 'on_start 交給 boot')
  const boot = fnBody(cn, 'boot')
  const judge = boot.indexOf('mark_if_crashed('), clear = boot.indexOf('note_start(')
  assert.ok(judge >= 0 && clear >= 0, 'boot 有判定也有 note_start')
  assert.ok(judge < clear, '判定要在 note_start 之前，不然心跳檔已被蓋掉（行為由 Rust 測試真的跑一遍守，這裡擋有人改順序又改測試）')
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
