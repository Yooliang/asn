import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  FLAG_ROW, RUST_BASELINE, RUST_BASELINE_GIT, RUST_SCOPE, cfgTestModuleFiles, countRustChineseLines, explainRustBetter, explainRustWorse, isCountedRustFile, rustChineseLines, scanRustChinese,
} from '../../../ci/rust-chinese-ratchet.mjs'
import { addedSinceBase, compareCounts, movedLinesSince, readBaseline } from '../../../ci/ui-chinese-ratchet.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'
import { renamedSince } from '../../../ci/comment-lines.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const scan = scanRustChinese()
const baseline = readBaseline(RUST_BASELINE)
const baseRef = resolveBaseRef(repoRoot).ref
const renames = baseRef ? renamedSince(repoRoot, baseRef) : new Map()
const baseBaseline = baseRef && existsAt(root, baseRef, RUST_BASELINE_GIT) ? JSON.parse(showAt(root, baseRef, RUST_BASELINE_GIT)).files : baseline
const moved = baseRef ? movedLinesSince(repoRoot, baseRef, baseBaseline, scan.files, renames, RUST_SCOPE) : {}

test('#6546 前提：掃得到足夠的 Rust 檔，基準形狀正確，測試檔不算', () => {
  assert.ok(scan.scanned >= 600, `只掃到 ${scan.scanned} 個檔，src-tauri/src 可能沒掃全`)
  assert.ok(scan.scanned >= Object.keys(baseline).length, `只掃到 ${scan.scanned} 個檔，比基準列的 ${Object.keys(baseline).length} 個還少，守門會是空的`)
  assert.deepEqual(Object.keys(baseline), Object.keys(baseline).sort(), '基準要排序')
  for (const [file, n] of Object.entries(baseline)) {
    assert.match(file, /^app\/src-tauri\/src\/.+\.rs$/)
    assert.ok(isCountedRustFile(file), `${file} 是測試檔，不該進基準`)
    assert.ok(Number.isInteger(n) && n > 0, `${file} 的基準要是正整數`)
  }
  assert.equal(isCountedRustFile('app/src-tauri/src/a/tests.rs'), false)
  assert.equal(isCountedRustFile('app/src-tauri/src/a/x_tests.rs'), false)
  assert.equal(isCountedRustFile('app/src-tauri/src/a/tests/x.rs'), false)
  assert.equal(isCountedRustFile('app/src-tauri/src/testsupport.rs'), false)
  assert.equal(isCountedRustFile('app/src-tauri/src/a/x.rs'), true)
})

test('#6546 棘輪（不准增加）：每個檔寫死的中文行數不准超過基準', () => {
  assert.deepEqual(Object.keys(scan.files).filter(file => !(file in baseline)), [], '有寫死中文的檔都要進基準（拆檔搬過去的新檔跑 --update 進基準）')
  const { worse } = compareCounts(baseline, scan.files, renames, moved)
  assert.deepEqual(worse, [], explainRustWorse(worse))
})

test('#6546 棘輪（只准減少）：中文變少的檔，基準要跟著降', () => {
  const { better } = compareCounts(baseline, scan.files, renames)
  assert.deepEqual(better, [], explainRustBetter(better))
})

test('#6546 基準檔只准降不准升：每一檔都不准比 PR base 上的基準高', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, RUST_BASELINE_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const base = JSON.parse(showAt(root, ref, RUST_BASELINE_GIT)).files
  assert.deepEqual(addedSinceBase(base, baseline, renamedSince(repoRoot, ref), moved), [], '基準只准減少：新的寫死中文請搬進字串表，不要放進基準')
})

test('#6546 自證：新加一句中文錯誤會被抓，加在 cfg(test)／elog!／olog!／.line(／註解裡不算', () => {
  const sample = [
    'fn a() -> &str { "找不到這一台" }',
    '// 註解裡的中文',
    'fn b() { elog!("記錄裡的中文"); }',
    'fn c() { olog!("記錄裡的中文"); log.line("記錄裡的中文"); }',
    '#[cfg(test)]',
    'mod tests { fn t() { let s = "測試裡的中文"; } }',
    '#[cfg(test)]',
    'mod golden;',
    'fn d() -> &str { "後面的中文照樣掃到" }',
    '/* 區塊註解的中文 */',
    'fn e() { let n = 1; } // 行尾註解的中文',
  ].join('\n')
  assert.deepEqual(rustChineseLines(sample), [
    'fn a() -> &str { "找不到這一台" }',
    'fn d() -> &str { "後面的中文照樣掃到" }',
  ])
  assert.equal(countRustChineseLines('fn a() -> &str { "新錯誤" }\n'), 1)
  const { worse } = compareCounts({ 'app/src-tauri/src/a.rs': 1 }, { 'app/src-tauri/src/a.rs': 2, 'app/src-tauri/src/b.rs': 1 })
  assert.deepEqual(worse, [
    { file: 'app/src-tauri/src/a.rs', now: 2, allowed: 1 },
    { file: 'app/src-tauri/src/b.rs', now: 1, allowed: 0 },
  ])
  assert.match(explainRustWorse(worse), /app\/src-tauri\/src\/a\.rs：現在 2 行，基準 1 行/)
  assert.match(explainRustBetter([{ file: 'app/src-tauri/src/a.rs', allowed: 3, now: 1 }]), /rust-chinese-ratchet\.mjs --update/)
})

test('#6546 環境變數登記表的說明不算：只給開發看，只有登記表有這種列，正式程式不拿去顯示', () => {
  const row = 'prod("ASN_X", None, "關（設 1 開）", "做什麼用", &["a.rs"], NO_FN),'
  assert.equal(countRustChineseLines(`static F: &[Flag] = &[\n    ${row}\n];\n`), 0)
  assert.equal(countRustChineseLines('const NO_FN: Pin = Pin::Unpinned("沒有可呼叫的函式");\nfn a() { show("prod(壞了"); }\n'), 2)
  const src = path.join(repoRoot, 'app/src-tauri/src')
  const files = fs.readdirSync(src, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => f.endsWith('.rs'))
  const read = f => fs.readFileSync(path.join(src, f), 'utf8')
  assert.deepEqual(files.filter(f => read(f).split('\n').some(line => FLAG_ROW.test(line.trim()))), ['flags/table.rs'])
  assert.deepEqual(files.filter(f => /\bFLAGS\b/.test(read(f)) && isCountedRustFile(`app/src-tauri/src/${f}`) && /\.(?:purpose|default)\b/.test(rustProd(read(f)))), [])
})

test('#6546 自證：cfg(test) 掛在函式上不是測試區塊，後面的中文照樣掃到', () => {
  const sample = [
    'trait T {',
    '    #[cfg(test)]',
    '    fn probe(&self);',
    '}',
    'fn a() -> &str { "找不到編號" }',
  ].join('\n')
  assert.deepEqual(rustChineseLines(sample), ['fn a() -> &str { "找不到編號" }'])
})

test('#6546 自證：拆檔逐行對照刪掉的舊行，測試檔刪掉的中文不能拿去抵新檔', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-chinese-moved-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
  const line = 'fn a() -> &str { "取消" }\n'
  try {
    git('init', '-q')
    put('app/src-tauri/src/old.rs', 'fn b() -> &str { "確定" }\n')
    put('app/src-tauri/src/old_tests.rs', line)
    git('add', '-A'); git('commit', '-qm', 'base')
    const ref = git('rev-parse', 'HEAD')
    put('app/src-tauri/src/old.rs', 'fn b() -> &str { "ok" }\n')
    put('app/src-tauri/src/old_tests.rs', 'fn a() -> &str { "ok" }\n')
    put('app/src-tauri/src/new.rs', `${line}fn b() -> &str { "確定" }\n`)
    git('add', '-A')
    assert.deepEqual(movedLinesSince(dir, ref, { 'app/src-tauri/src/old.rs': 1 }, { 'app/src-tauri/src/new.rs': 2 }, new Map(), RUST_SCOPE),
      { 'app/src-tauri/src/new.rs': 1 }, '只有從正式程式搬來的那一行算數')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#6546 自證：cfg(test) 宣告的外部測試模組檔整檔不算，正式宣告過的照算', () => {
  const root = 'app/src-tauri/src'
  const testOnly = cfgTestModuleFiles({
    [`${root}/lib.rs`]: '#[cfg(test)] #[path = "util/golden_util.rs"]\nmod golden_util;\n#[cfg(any(test, desktop))] #[path = "util/file_lock.rs"] mod file_lock;\n#[path = "launch/dual.rs"] mod dual;\nmod launch;',
    [`${root}/launch.rs`]: '#[cfg(test)]\nmod golden;\n#[cfg(all(test, unix))]\nmod live;\nmod term;\n#[cfg(test)]\nmod dual;',
    [`${root}/launch/term.rs`]: 'mod dual;\n#[cfg(test)]\nmod notice_tests { mod key; }',
    [`${root}/launch/golden.rs`]: 'mod helper;\nfn t() { let s = "黃金檔的中文"; }',
    [`${root}/launch/golden/helper.rs`]: 'fn t() { let s = "子模組的中文"; }',
  })
  for (const file of ['util/golden_util.rs', 'launch/golden.rs', 'launch/golden/mod.rs', 'launch/golden/helper.rs', 'launch/live.rs', 'launch/term/notice_tests/key.rs']) {
    assert.ok(testOnly.has(`${root}/${file}`), `${file} 是 cfg(test) 外部測試模組，不該算`)
  }
  for (const file of ['util/file_lock.rs', 'launch/term.rs', 'launch/dual.rs', 'launch/term/dual.rs', 'lib.rs']) {
    assert.ok(!testOnly.has(`${root}/${file}`), `${file} 有正式宣告，照算`)
  }
  for (const file of ['launch/term/golden.rs', 'bridge/engines/golden.rs', 'util/golden_util.rs', 'bridge/core/fail_notice/notice_tests/key.rs']) {
    assert.ok(!(file in scan.files) && !(`${root}/${file}` in baseline), `${file} 不該進基準`)
    assert.equal(RUST_SCOPE.counted(`${root}/${file}`), false, `${file} 刪掉的中文不能拿去抵新檔`)
  }
  assert.equal(RUST_SCOPE.counted(`${root}/lib.rs`), true)
})
