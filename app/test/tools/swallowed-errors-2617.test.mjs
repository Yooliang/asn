import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  SWALLOW_BASELINE_GIT, SWALLOW_HOW, SWALLOW_UPDATE_CMD, badExempt, compareSwallowed, explainSwallowed,
  isScannedForSwallow, readSwallowBaseline, scanSwallowed, swallowBaselineText, swallowedLines,
} from '../../../ci/swallowed-errors.mjs'
import { baselineGrowth, renamedSince, scannedFiles } from '../../../ci/comment-lines.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const baseline = readSwallowBaseline()
const current = scanSwallowed(repoRoot)

test('#2617 不准增加：沒有任何檔案吞掉錯誤的處數超過基準加豁免', () => {
  const { worse } = compareSwallowed(baseline, current)
  assert.equal(worse.length, 0, `${explainSwallowed(worse, repoRoot)}\n${SWALLOW_HOW}`)
})

test('#2617 只准減少：處數變少了，基準要跟著更新', () => {
  const { better } = compareSwallowed(baseline, current)
  assert.deepEqual(better.map(b => `${b.file}：基準 ${b.allowed}，現在 ${b.now}`), [], `重新產生：${SWALLOW_UPDATE_CMD}（豁免的處數手動改）`)
})

test('#2617 舊帳只准減少：相對 PR base，files 欄不准變多、不准加新檔案', t => {
  const { ref, skip } = resolveBaseRef(repoRoot)
  if (skip) return t.skip(skip)
  if (!existsAt(repoRoot, ref, SWALLOW_BASELINE_GIT)) return t.skip('PR base 上還沒有這份基準（第一次加入）')
  const old = JSON.parse(showAt(repoRoot, ref, SWALLOW_BASELINE_GIT)).files
  const { grew, added } = baselineGrowth(old, baseline.files, renamedSince(repoRoot, ref))
  assert.deepEqual({ grew, added }, { grew: [], added: [] }, SWALLOW_HOW)
})

test('#2617 基準檔的形狀：排序固定、正整數、檔案在掃描範圍內、豁免都有原因', () => {
  const inScope = new Set(scannedFiles(repoRoot).filter(isScannedForSwallow))
  for (const part of [baseline.files, baseline.exempt]) {
    assert.deepEqual(Object.keys(part), Object.keys(part).sort(), `鍵要排序。重新產生：${SWALLOW_UPDATE_CMD}`)
    for (const file of Object.keys(part)) assert.ok(inScope.has(file), `${file} 不在掃描範圍或已不存在`)
  }
  for (const [file, n] of Object.entries(baseline.files)) assert.ok(Number.isInteger(n) && n > 0, `${file}：${n}`)
  assert.deepEqual(badExempt(baseline.exempt), [], '豁免要有 count（正整數）與 why（原因）')
})

const front = (code, file = 'app/ui/lib/x.mjs') => swallowedLines(code, file).length

test('#2617 自證 前端：空的 catch 與回空的 .catch 都算，註解不算理由', () => {
  const counted = [
    'try { a() } catch {}',
    'try { a() } catch (e) {\n  // 舊版沒有這個指令就不顯示\n}',
    'p.catch(() => {})',
    'p.catch(_ => null)',
    'p.catch((e) => undefined)',
    'p.catch(async () => false)',
    'p.catch(() => [])',
    'p.catch(function () {})',
    'p.catch(\n  () => {},\n)',
  ]
  for (const code of counted) assert.equal(front(code), 1, code)
  assert.equal(front('<script>try { a() } catch {}</script>', 'app/ui/pages/x/x.html'), 1)
})

test('#2617 自證 前端：有記 log、有處理、有回別的值的不算', () => {
  const kept = [
    'try { a() } catch (e) { console.info("[x]", e) }',
    'p.catch(e => { console.info(e); return null })',
    'p.catch(() => fallback)',
    'p.catch(() => nullable())',
    'p.catch(report)',
    '// p.catch(() => {})',
  ]
  for (const code of kept) assert.equal(front(code), 0, code)
})

const rust = code => swallowedLines(code, 'app/src-tauri/src/x.rs').length

test('#2617 自證 Rust：let _ = 或 _ = 丟掉呼叫結果才算，select! 分支不算', () => {
  const counted = [
    'let _ = std::fs::remove_file(p);',
    'let _ = tx.send(a);',
    'let _ = writeln!(out, "x");',
    'let _: Result<(), E> = f();',
    'let _ = relay\n    .api()\n    .map(|x| { x; 1 });',
    'let _ = g::<T>();',
    '_ = f();',
    '_ = tx.send(a);',
    'if c { _ = f(); }',
    'done(); _ = f();',
  ]
  for (const code of counted) assert.equal(rust(`fn a() {\n    ${code}\n}`), 1, code)
  const kept = [
    'let _ = handle;', 'let _ = (old, new);', 'let _guard = lock();', '// let _ = commented();',
    'let s = "let _ = quoted();";', 'x.send().ok();', 'let v = parse().unwrap_or_default();',
    '_ = handle;', 'match x { _ => f(), }', 'if a == b { f(); }',
    'tokio::select! {\n        _ = tokio::time::sleep(d) => {}\n        _ = stop.recv() => return,\n    }',
  ]
  for (const code of kept) assert.equal(rust(`fn a() {\n    ${code}\n}`), 0, code)
  assert.equal(rust('#[cfg(test)]\nmod tests {\n    fn t() { let _ = f(); }\n}'), 0, '測試模組不算')
  assert.equal(isScannedForSwallow('app/src-tauri/src/launch/foo_tests.rs'), false)
  assert.equal(isScannedForSwallow('app/src-tauri/src/testsupport.rs'), false)
})

test('#2617 自證 真的檔案多寫一個吞法就紅；寫原因列豁免才過，沒寫原因不算', () => {
  for (const [ext, added] of [['.mjs', '\nx.catch(() => {})\n'], ['.rs', '\nfn zz() { let _ = std::fs::remove_file("a"); }\n']]) {
    const file = Object.keys(baseline.files).find(f => f.endsWith(ext) && !baseline.exempt[f])
    const text = fs.readFileSync(path.join(repoRoot, file), 'utf8') + added
    const now = { ...current, [file]: swallowedLines(text, file).length }
    const red = base => compareSwallowed(base, now).worse.some(w => w.file === file)
    assert.equal(red(baseline), true)
    const excused = { ...baseline, exempt: { ...baseline.exempt, [file]: { count: 1, why: '清暫存檔，刪不掉下次再清' } } }
    assert.equal(red(excused), false)
    assert.deepEqual(badExempt({ [file]: { count: 1, why: '略' } }), [file])
    assert.equal(JSON.parse(swallowBaselineText(now, excused.exempt)).files[file], baseline.files[file])
  }
})
