// #2479 T05 守門：夥伴名字上限只有一個數字（60），電腦端、畫面端、後台函式端各寫一份常數，其他地方一律引用。
//  - 三份常數（加上單獨安裝、import 不到畫面模組的 pi 擴充）要一致；後台資料庫的最新定義也要一致。
//  - 管夥伴名字的那幾個位置不准再寫死 40 或 60。設備名、帳號名的 40 是別的規則，不在清單裡。
// 跑法：在 relay/asn 底下 node --test test/rust/partner-name-max.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const read = f => fs.readFileSync(path.join(REPO, f), 'utf8').replace(/\r\n/g, '\n')
const RS = 'relay/asn/src-tauri/src'
const UI = 'relay/asn/ui'
const EDGE = 'supabase/functions/_shared'
const MAX = 60

// 常數定義處：檔 → 取出數字的樣式
const SOURCES = [
  [`${RS}/mailroom/names.rs`, /macro_rules! partner_name_max \{\s*\(\) => \{\s*(\d+)\s*\};\s*\}/],
  [`${UI}/lib/partner/partner-name.mjs`, /^export const PARTNER_NAME_MAX = (\d+)$/m],
  [`${EDGE}/partner_name.ts`, /^export const PARTNER_NAME_MAX = (\d+);$/m],
  ['relay/pi-extension/inbox.mjs', /^export const MAX_NAME = (\d+)$/m],
]

// 管夥伴名字的位置：檔 → [那一行認得出來的樣式, 這一行必須引用的寫法]。每個樣式至少要對到一行（改名搬走了就會紅，要跟著改清單）
const REF = /PARTNER_NAME_MAX|partner_name_max!|MAX_NAME|NAME_RULE_ERR|NAME_RE\b|_HINT\b/
const SPOTS = {
  [`${RS}/launch/config.rs`]: [/name\.chars\(\)\.count\(\) >/],
  [`${RS}/launch/resume_name.rs`]: [/const (CLOSED_)?NAME_RULE_TEXT/],
  [`${RS}/launch/mod.rs`]: [/^\s*"bad_name" =>/],
  [`${RS}/launch/term.rs`]: [/pub const MAX_TITLE_CHARS/],
  [`${RS}/launch/live_process.rs`]: [/holders\.iter\(\)\.find_map\(\|h\| h\.name/],
  [`${RS}/launch/claude_screen/held.rs`]: [/const HELD_SENDER_MAX/],   // claude_screen.rs 切開後，扣住訊息那一塊在 held.rs
  [`${RS}/bridge/core/name_notice.rs`]: [/不合 ASN 的命名規則（只用/],
  [`${RS}/bridge/engines/acp_config.rs`]: [/s\.chars\(\)\.count\(\) <=/, /name 只能是字母、數字、中文、連字號/],
  [`${RS}/bridge/engines/pi.rs`]: [/t\.trim\(\)\.chars\(\)\.take\(/],
  [`${RS}/bridge/mail.rs`]: [/join\(" "\)\.chars\(\)\.take\(/],
  [`${RS}/bridge/rooms.rs`]: [/join\("_"\)\.chars\(\)\.take\(/],
  [`${RS}/relay/builders.rs`]: [/\.contains\(&n\) && s\.chars\(\)\.enumerate/, /^(?:pub\(super\) )?const LAUNCH_NAME_HINT/],
  [`${RS}/bridge/partner_ops.rs`]: [/^const NEW_NAME_HINT/, /clean\((?:&self\.new_name|&op\.name|&job\.window|new|&t\.name), [^)]*\)/g],
  [`${RS}/bridge/partner_ops/compact.rs`]: [/clean\((?:&?name|&w\.name|m), [^)]*\)/g],
  [`${RS}/bridge/partner_ops/handoff_wait.rs`]: [/clean\(name, [^)]*\)/g],
  [`${UI}/pages/list/list.html`]: [/v-model="partnerDlg\.name"/],
  [`${UI}/pages/m/m.html`]: [/v-model="lch\.name"/, /v-model="ops\.newName"/],
  [`${UI}/lib/partner/partner-ops-ui.mjs`]: [/v-model="form\.newName"/, /要改成什麼名字|改成什麼名字？/],
  [`${UI}/lib/mobile/mobile-launch.mjs`]: [/^export const NAME_RE\b/, /^export const NAME_RULE_ERR/, /NAME_RE\.test\(/, /^\s*bad_name:/],
  [`${UI}/lib/partner/partner-ops.mjs`]: [/NAME_RE\.test\(/, /^\s*bad_name:/],
  [`${UI}/lib/chat/reply-quote.mjs`]: [/^const cleanAuthor/, /^const QUOTE_RE/],
  [`${EDGE}/launch.ts`]: [/^export const LAUNCH_NAME_RE/, /^\s*bad_name:/],
  [`${EDGE}/partner_ops.ts`]: [/^\s*bad_name:/],
  [`${EDGE}/rooms.ts`]: [/const name = rest\.slice\(0,/],
  ['relay/pi-extension/inbox.mjs']: [/^const RENAME_RE/, /^\s*\.slice\(0, \w+\)$/],
}
// 寫死的數字：獨立的 39／40／59／60（變數名裡的數字不算）
const LITERAL = /(?<![\w.])(39|40|59|60)(?![\w])/

/** 回違規清單：樣式對不到、寫死數字、沒引用常數。帶 g 的樣式只查對到的那一段（同一行有別的長度），其他查整行 */
function spotProblems(file, patterns, text) {
  const out = []
  const lines = text.split('\n')
  for (const p of patterns) {
    const hit = lines.flatMap((l, i) => (p.global ? l.match(p) ?? [] : p.test(l) ? [l] : []).map(s => [s, i + 1]))
    if (!hit.length) out.push(`${file}：找不到 ${p}（位置搬走了就改這份清單）`)
    for (const [l, n] of hit) {
      if (LITERAL.test(l)) out.push(`${file}:${n} 寫死了長度：${l.trim().slice(0, 120)}`)
      else if (!REF.test(l)) out.push(`${file}:${n} 沒有引用夥伴名字上限常數：${l.trim().slice(0, 120)}`)
    }
  }
  return out
}

test('#2479 夥伴名字上限：各語言的常數都是 60', () => {
  for (const [file, re] of SOURCES) {
    const m = read(file).match(re)
    assert.ok(m, `${file} 找不到上限常數`)
    assert.equal(Number(m[1]), MAX, file)
  }
  // 電腦端的數字寫在巨集裡；邏輯用的常數一定要接這個巨集，不然改常數抓不到
  assert.match(read(`${RS}/mailroom/names.rs`), /^pub const PARTNER_NAME_MAX: usize = partner_name_max!\(\);$/m, 'names.rs 的常數要接巨集')
})

test('#2479 夥伴名字上限：管名字的位置都引用常數，不寫死數字', () => {
  assert.deepEqual(Object.entries(SPOTS).flatMap(([f, ps]) => spotProblems(f, ps, read(f))), [])
})

test('#2479 夥伴名字上限：守門本身抓得到寫死、沒引用、位置不見', () => {
  const p = [/^const X/]
  assert.equal(spotProblems('a', p, 'const X = 40').length, 1)
  assert.equal(spotProblems('a', p, 'const X = 60').length, 1)
  assert.equal(spotProblems('a', p, 'const X = n.slice(0, 80)').length, 1)
  assert.equal(spotProblems('a', p, 'const Y = 1').length, 1)
  assert.deepEqual(spotProblems('a', p, 'const X = PARTNER_NAME_MAX'), [])
  const seg = [/clean\(name, [^)]*\)/g]
  assert.deepEqual(spotProblems('a', seg, 'log(clean(id, 40), clean(name, PARTNER_NAME_MAX))'), [])
  assert.equal(spotProblems('a', seg, 'log(clean(name, PARTNER_NAME_MAX), clean(name, 40))').length, 1)
})

// 後台資料庫的兩道限制：名字規則函式與改名新名字欄位。標準答案從 migrations 讀「最新的那一份定義」
const MIG = 'supabase/migrations'
const migrations = () => fs.readdirSync(path.join(REPO, MIG)).filter(f => f.endsWith('.sql')).sort().map(f => read(`${MIG}/${f}`))
const latest = re => migrations().flatMap(sql => [...sql.matchAll(re)].map(m => Number(m[1]))).at(-1)

test('#2479 夥伴名字上限：資料庫的名字規則與改名欄位限制跟電腦端一致', () => {
  const rule = latest(/function\s+public\.(?:asn|irori)_relay_launch_name_ok\s*\([^$]*\$function\$[^$]*?\{0,(\d+)\}\$'/gi)
  assert.equal(rule + 1, MAX, 'asn_relay_launch_name_ok 最新定義')
  const column = latest(/(?:\bnew_name text check \(|constraint partner_ops_new_name_check\s+check \()new_name is null or char_length\(new_name\) between 1 and (\d+)\)/gi)
  assert.equal(column, MAX, 'relay.partner_ops.new_name 最新限制')
})
