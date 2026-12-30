import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASELINE, compareCounts, platformNote, countDeadAllows, maskRust, parseCargoJson, readBaseline, reportLines, scanAllows, shrinkCounts, UPDATE_CMD } from '../../../ci/rust-dead-code.mjs'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = path.join(APP, '..')
const readLf = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const REAL = readLf(path.join(APP, 'test/tools/fixtures-5232/cargo-dead-code.jsonl'))
const SCREEN = 'src/launch/term/screen_actions.rs'
const OPEN = 'src/launch/term/open.rs'
const SETTINGS = 'src/settings/mod.rs'
const withoutName = (text, item) => text.split('\n').map(l => {
  if (!l.startsWith('{')) return l
  const m = JSON.parse(l)
  if (!m.message) return l
  m.message.spans = m.message.spans.filter(s => !(s.is_primary && s.text[0].text.slice(s.text[0].highlight_start - 1, s.text[0].highlight_end - 1) === item))
  return JSON.stringify(m)
}).join('\n')

test('#5232 項目名稱從編譯器標的位置取：一則列好幾個名字、超過六個只寫「multiple」都拆成一項一項，別的警告不收', () => {
  const got = parseCargoJson(REAL)
  assert.deepEqual(Object.keys(got).sort(), [OPEN, SCREEN, SETTINGS])
  assert.deepEqual(got[SETTINGS], { SCOPE: 1, Scope: 1, data: 1, extra: 1, home: 1, work: 1 })
  assert.deepEqual(Object.keys(got[SCREEN]).sort(), ['partner_screen_code', 'permission_answer_with', 'permission_choose_with', 'permission_prompt_with'])
  assert.deepEqual(got[OPEN], { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1 }, 'rustc 對七個以上的死方法只寫 multiple methods are never used，名字要從位置取')
})

test('#5232 把已刪的 partner_screen_code 加回去會紅，訊息寫出檔案、名稱和怎麼處理', () => {
  const base = parseCargoJson(withoutName(REAL, 'partner_screen_code'))
  const r = compareCounts(base, parseCargoJson(REAL))
  assert.deepEqual(r.worse, [{ file: SCREEN, item: 'partner_screen_code', base: 0, now: 1 }])
  assert.match(reportLines('warnings', r).join('\n'), /新的 Rust 死碼[\s\S]*請刪掉[\s\S]*src\/launch\/term\/screen_actions\.rs partner_screen_code：基準 0，現在 1/)
})

test('#5232 刪掉一批裡的一個（含常數與函式混在一起的那批）只會提示縮基準，不會被當成新增', () => {
  const base = parseCargoJson(REAL)
  for (const name of ['extra', 'g', 'permission_choose_with']) {
    const r = compareCounts(base, parseCargoJson(withoutName(REAL, name)))
    assert.deepEqual(r.worse, [], `刪 ${name} 不算新增`)
    assert.deepEqual(r.better.map(x => x.item), [name])
    assert.ok(reportLines('warnings', r).join('\n').includes(UPDATE_CMD), '少了要提示縮基準')
  }
})

test('#5232 縮基準只取交集，絕不會加', () => {
  const full = parseCargoJson(REAL), less = parseCargoJson(withoutName(REAL, 'extra'))
  assert.deepEqual(shrinkCounts(full, less), less)
  assert.deepEqual(shrinkCounts(less, full), less)
})

test('#5232 cargo 輸出不完整、編譯失敗、名稱抓不到時直接報錯，不會算成零筆', () => {
  assert.throws(() => parseCargoJson(REAL.replace(/.*build-finished.*\n/, '')), /沒有成功結束/)
  assert.throws(() => parseCargoJson(REAL.replace('"success": true', '"success": false')), /沒有成功結束/)
  assert.throws(() => parseCargoJson('{"reason":"compiler-message","message":{"level":"error"\n'), /不是完整的 JSON/)
  assert.throws(() => parseCargoJson(REAL.replaceAll('"highlight_end": ', '"highlight_end": -1 + ')), /不是完整的 JSON/)
  const nameless = REAL.split('\n').map(l => l.includes('enum `Scope`') ? l.replace('"highlight_start": ', '"highlight_start": 99, "x": ') : l).join('\n')
  assert.throws(() => parseCargoJson(nameless), /找不到項目名稱/)
  assert.throws(() => parseCargoJson(REAL.replaceAll('"src/settings/mod.rs"', '"src-tauri/src/settings/mod.rs"')), /不在 src\/ 底下/)
})

test('#5232 關閉死碼警告的屬性：allow、expect、cfg_attr 多層條件、warnings 都算；字串、註解、unused_imports 不算', () => {
  assert.equal(countDeadAllows('#[allow(dead_code)]\nfn a() {}'), 1)
  assert.equal(countDeadAllows('#![cfg_attr(not(desktop), allow(dead_code, unused_variables, unused_imports))]'), 1)
  assert.equal(countDeadAllows('    #[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))]'), 1)
  assert.equal(countDeadAllows('#[expect(unused)]\n#[allow(\n    dead_code,\n)]\n# [allow(warnings)]'), 3)
  assert.equal(countDeadAllows('#[allow(unused_imports)]\nlet s = "#[allow(dead_code)]";\nlet r = r#"#[allow(dead_code)]"#;\nlet c = \'"\';'), 0)
  assert.equal(maskRust("fn f<'a>(x: &'a str) { let c = '\\''; }"), "fn f<'a>(x: &'a str) { let c =     ; }")
})

test('#5232 棘輪：關閉死碼警告的屬性每個檔都沒有比基準多，也沒有少了卻沒縮基準', () => {
  assert.deepEqual(reportLines('allows', compareCounts(readBaseline().allows, scanAllows())), [])
})

test('#5232 基準裡的檔都還在（搬檔或刪檔後要縮基準）', () => {
  for (const f of Object.keys(readBaseline().warnings)) assert.ok(fs.existsSync(path.join(APP, 'src-tauri', f)), `基準裡的 ${f} 不存在：搬檔、改名或刪檔後請在 Linux 的 app 資料夾執行 ${UPDATE_CMD}`)
})

test('#5232 基準檔只准刪不准加：必須是 PR base（或本機 origin/main）上基準檔的子集（還沒有基準檔時略過）', t => {
  const { ref, skip } = resolveBaseRef(APP)
  if (skip) { t.skip(skip); return }
  const rel = path.relative(REPO, BASELINE).split(path.sep).join('/')
  if (!existsAt(APP, ref, rel)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const before = JSON.parse(showAt(APP, ref, rel)), now = readBaseline()
  for (const k of ['warnings', 'allows']) assert.deepEqual(compareCounts(before[k], now[k]).worse, [], `基準檔的 ${k} 只准減少：新的死碼請刪掉，不要放進基準`)
})

test('#5232 CI 的 rust-check 工作真的跑棘輪腳本（PR 與推 main 都跑）', () => {
  const wf = readLf(path.join(REPO, '.github/workflows/asn-linux-build.yml'))
  const start = wf.indexOf('\n  rust-check:')
  assert.ok(start >= 0, '找不到 rust-check 工作')
  const rest = wf.slice(start + 1)
  const next = rest.slice(1).search(/\n  [\w-]+:\n/)
  const job = next < 0 ? rest : rest.slice(0, next + 1)
  assert.match(job, /- name: Rust 死碼棘輪\n\s+run: node \.\.\/ci\/rust-dead-code\.mjs\n/)
})

test('#5232 Windows 檢出成 CRLF 時，fixture 與 workflow 讀進來照樣是 LF，兩支測試不會因換行紅', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'asn-5232-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'crlf.jsonl')
  fs.writeFileSync(file, REAL.replace(/\n/g, '\r\n'))
  const got = readLf(file)
  assert.equal(got, REAL)
  assert.throws(() => parseCargoJson(got.replace(/.*build-finished.*\n/, '')), /沒有成功結束/)
})

test('#5232 不在 Linux 上直接跑檢查時，先講差異可能只是平台不同、不要照著刪', () => {
  assert.equal(platformNote('linux', null), null)
  assert.equal(platformNote('win32', '/tmp/out.json'), null)
  for (const p of ['win32', 'darwin']) assert.match(platformNote(p, null), /不是 Linux.*不要照著刪/)
})
