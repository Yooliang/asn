import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  RUST_BASELINE, addedSinceBase, compareCounts, countRustChineseLines, explainBetter, explainWorse, readBaseline, scanRustChinese,
} from '../../../ci/ui-chinese-ratchet.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'
import { renamedSince } from '../../../ci/comment-lines.mjs'
import { rustShown, rustTestMods } from '../helpers/rust-source-scan.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const GOLDEN_GIT = 'app/test/golden/rust-chinese-baseline.json'
const scan = scanRustChinese()
const baseline = readBaseline(RUST_BASELINE)
const base = resolveBaseRef(repoRoot)
const renames = base.ref ? renamedSince(repoRoot, base.ref) : new Map()

test('#6546 前提：掃得到足夠的 Rust 檔，基準形狀正確，測試檔不算', () => {
  assert.ok(scan.scanned >= 500 && scan.scanned >= Object.keys(baseline).length, `只掃到 ${scan.scanned} 個檔`)
  assert.deepEqual(Object.keys(baseline), Object.keys(baseline).sort(), '基準要排序')
  for (const [file, n] of Object.entries(baseline)) {
    assert.match(file, /^app\/src-tauri\/src\/.+\.rs$/)
    assert.doesNotMatch(file, /\/tests\/|(?:^|\/)tests\.rs$|_tests\.rs$/)
    assert.ok(Number.isInteger(n) && n > 0, `${file} 的基準要是正整數`)
  }
})

test('#6546 棘輪（不准增加）：每個 Rust 檔寫死的中文行數不准超過基準', () => {
  const { worse } = compareCounts(baseline, scan.files, renames)
  assert.deepEqual(worse, [], explainWorse(worse))
})

test('#6546 棘輪（只准減少）：中文變少的檔，基準要跟著降', () => {
  const { better } = compareCounts(baseline, scan.files, renames)
  assert.deepEqual(better, [], explainBetter(better))
})

test('#6546 基準檔只准降不准升：每一檔都不准比 PR base 上的基準高', t => {
  if (base.skip) { t.skip(base.skip); return }
  if (!existsAt(repoRoot, base.ref, GOLDEN_GIT)) { t.skip(`${base.ref} 上還沒有基準檔（第一次加入）`); return }
  assert.deepEqual(addedSinceBase(JSON.parse(showAt(repoRoot, base.ref, GOLDEN_GIT)).files, baseline, renames), [], '基準只准減少：新的寫死中文請搬進字串表，不要放進基準')
})

const n = (...lines) => countRustChineseLines(lines.join('\n'))

test('#6546 自證：新加一句中文錯誤會被抓；註解、寫記錄的不算', () => {
  assert.equal(n('fn a() -> Result<(), String> { Err("找不到這台電腦".into()) }'), 1)
  assert.equal(n('// 找不到', '/* 找不到 */', 'let a = 1; // 找不到', '/// 說明', 'let url = "https://x"; // 網址'), 0)
  assert.equal(n('elog!("開不起來：{e}");', 'olog!("開不起來");', 'self.log.line("開不起來");', 'crate::gui_log("開不起來");', 'log_line("開不起來");'), 0)
  assert.equal(n('self.log(match ok {', '    true => "換方法後完成",', '    false => "還是失敗",', '});', 'Err("這句要算")'), 1, '寫記錄跨好幾行也略過，後面的照算')
  assert.equal(n('dialog("要算")', 'let s = "請看 log（要算）";', 'show_catalog("要算")'), 3, '名字裡剛好有 log 的不是寫記錄')
})

test('#6546 自證：測試用的整段不算，前後的正式程式照算', () => {
  const t = (...item) => n('const A: &str = "前";', ...item, 'const B: &str = "後";')
  assert.equal(t('#[cfg(test)]', 'mod tests {', '    fn f() { let a = "}"; let b = "測試"; }', '}'), 2)
  assert.equal(t('#[cfg(all(test, windows))]', '#[allow(dead_code)]', 'pub(crate) fn only_test<A, B>(a: A, b: B) -> [u8; 2] {', '    panic!("測試")', '}'), 2)
  assert.equal(t('#[cfg(test)]', 'const T: [&str; 2] = ["測試", "甲"];'), 2)
  assert.equal(t('#[cfg(test)]', 'let x = if a { "測試" } else { "甲" };'), 2)
  assert.equal(t('#[cfg(test)]', 'if hook() { return Err("測試"); } else { panic!("甲") }'), 2)
  assert.equal(t('S {', '    #[cfg(test)]', '    hint: "測試",', '    title: "要算",', '}'), 3)
  assert.equal(t('trait T {', '    #[cfg(test)]', '    fn probe(&self);', '    fn name() -> &str { "要算" }', '}'), 3)
  assert.equal(t('#[cfg(any(test, windows))]', 'fn both() { say("要算") }'), 3, '正式版也會編進去的照算')
  assert.equal(t('#[cfg(not(test))]', 'fn real() { say("要算") }'), 3)
})

test('#6546 遮掉之後行數不變，行號對得上原檔', () => {
  const src = 'fn a() {}\n#[cfg(test)]\nmod tests {\n  fn f() {}\n}\nelog!(\n  "x"\n);\nfn b() {}\n'
  assert.equal(rustShown(src).split('\n').length, src.split('\n').length)
  assert.equal(rustShown(src).split('\n')[8], 'fn b() {}')
})

test('#6546 只給測試用的外部檔整支不算：同名檔、資料夾、另外指路徑的都認得', () => {
  assert.deepEqual(rustTestMods('#[cfg(test)] #[path = "util/a.rs"] mod a;\n#[cfg(test)]\nmod b;\nmod c;\n#[cfg(test)]\nmod d { }'), [{ name: 'a', path: 'util/a.rs' }, { name: 'b', path: null }])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-chinese-'))
  try {
    const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
    put('lib.rs', '#[cfg(test)] #[path = "util/a.rs"] mod a;\nmod area;\n')
    put('util/a.rs', 'const X: &str = "測試";\n')
    put('area.rs', '#[cfg(test)]\nmod probe;\nmod real;\n')
    put('area/probe.rs', 'mod deep;\nconst X: &str = "測試";\n')
    put('area/probe/deep.rs', 'const X: &str = "測試";\n')
    put('area/real.rs', 'const X: &str = "要算";\n')
    put('area/tests.rs', 'const X: &str = "測試";\n')
    put('area/tests/more.rs', 'const X: &str = "測試";\n')
    const found = scanRustChinese(dir)
    assert.deepEqual(Object.keys(found.files).map(f => path.basename(f)), ['real.rs'])
    assert.equal(found.scanned, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
