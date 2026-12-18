import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareCounts, countDeadAllows, deadItemsOf, parseCargoJson, readBaseline, reportLines, scanAllows, shrinkCounts, UPDATE_CMD } from '../../../ci/rust-dead-code.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = path.join(APP, '..')

const cargoLine = (message, file, code = 'dead_code') => JSON.stringify({ reason: 'compiler-message', message: { code: { code, explanation: null }, message, spans: [{ file_name: file, is_primary: false, line_start: 8 }, { file_name: file, is_primary: true, line_start: 61 }] } })
const SCREEN = 'src/launch/term/screen_actions.rs'
const BEFORE = [
  cargoLine('methods `permission_prompt_with`, `permission_choose_with`, and `permission_answer_with` are never used', SCREEN),
  cargoLine('fields `data`, `home`, and `work` are never read', 'src/settings/mod.rs'),
  cargoLine('associated items `SCOPE` and `extra` are never used', 'src/settings/mod.rs'),
  cargoLine('unused import: `std::io`', 'src/settings/mod.rs', 'unused_imports'),
  '{"reason":"build-finished","success":true}',
].join('\n')

test('#5232 一則警告裡列好幾個名字時拆成一項一項，種類用單數', () => {
  assert.deepEqual(deadItemsOf('function `roots` is never used'), ['function roots'])
  assert.deepEqual(deadItemsOf('associated items `SCOPE` and `extra` are never used'), ['associated item SCOPE', 'associated item extra'])
  assert.deepEqual(deadItemsOf('fields `data`, `home`, and `work` are never read'), ['field data', 'field home', 'field work'])
  assert.deepEqual(parseCargoJson(BEFORE), {
    [SCREEN]: { 'method permission_answer_with': 1, 'method permission_choose_with': 1, 'method permission_prompt_with': 1 },
    'src/settings/mod.rs': { 'associated item SCOPE': 1, 'associated item extra': 1, 'field data': 1, 'field home': 1, 'field work': 1 },
  }, '只收死碼，別的警告與相依套件不收')
})

test('#5232 把刪掉的 partner_screen_code 加回去會紅；刪掉同一則裡的另一個不會被當成新增', () => {
  const base = parseCargoJson(BEFORE)
  const readded = parseCargoJson(BEFORE.replace('methods `permission_prompt_with`', 'methods `partner_screen_code`, `permission_prompt_with`'))
  const r = compareCounts(base, readded)
  assert.deepEqual(r.worse, [{ file: SCREEN, item: 'method partner_screen_code', base: 0, now: 1 }])
  assert.match(reportLines('warnings', r).join('\n'), /新的 Rust 死碼[\s\S]*method partner_screen_code：基準 0，現在 1/)
  const removedOne = parseCargoJson(BEFORE.replace('`permission_choose_with`, and ', ''))
  const r2 = compareCounts(base, removedOne)
  assert.deepEqual(r2.worse, [], '刪死碼不算新增')
  assert.deepEqual(r2.better.map(x => x.item), ['method permission_choose_with'])
  assert.ok(reportLines('warnings', r2).join('\n').includes(UPDATE_CMD), '少了要提示縮基準')
  assert.deepEqual(shrinkCounts(base, removedOne), removedOne, '縮基準只會取交集')
  assert.deepEqual(shrinkCounts(removedOne, base), removedOne, '縮基準絕不會加')
})

test('#5232 關閉死碼警告的屬性：allow、expect、cfg_attr 包多層條件都算，unused_imports 不算', () => {
  assert.equal(countDeadAllows('#[allow(dead_code)]\nfn a() {}'), 1)
  assert.equal(countDeadAllows('#![cfg_attr(not(desktop), allow(dead_code, unused_variables, unused_imports))]'), 1)
  assert.equal(countDeadAllows('    #[cfg_attr(not(all(feature = "gui", desktop)), allow(dead_code))]'), 1)
  assert.equal(countDeadAllows('#[expect(unused)]\n#[allow(\n    dead_code,\n)]'), 2)
  assert.equal(countDeadAllows('#[allow(unused_imports)]\n#[cfg(test)]\nlet s = "allow(dead_code)";'), 0)
})

test('#5232 棘輪：關閉死碼警告的屬性每個檔都沒有比基準多，也沒有少了卻沒縮基準', () => {
  const r = compareCounts(readBaseline().allows, scanAllows())
  assert.deepEqual(reportLines('allows', r), [])
})

test('#5232 基準裡的檔都在；CI 的 PR 層真的跑棘輪腳本', () => {
  const { warnings } = readBaseline()
  for (const f of Object.keys(warnings)) assert.ok(fs.existsSync(path.join(APP, 'src-tauri', f)), `基準裡的 ${f} 不存在`)
  const wf = fs.readFileSync(path.join(REPO, '.github/workflows/asn-linux-build.yml'), 'utf8')
  const start = wf.indexOf('\n  rust-test:')
  const rest = wf.slice(start + 1)
  const next = rest.slice(1).search(/\n  [\w-]+:\n/)
  const job = next < 0 ? rest : rest.slice(0, next + 1)
  assert.match(job, /- name: Rust 死碼棘輪\n\s+if: \$\{\{ github\.event_name == 'pull_request' \}\}\n\s+run: node \.\.\/ci\/rust-dead-code\.mjs\n/)
})
