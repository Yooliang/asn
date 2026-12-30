import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALLOWLIST_GIT, addedAllowlistEntries, allowlistBaselineErrors, allowlistShapeErrors, applyAllowlist, readAllowlist,
} from '../../../ci/chinese-allowlist.mjs'
import { BASELINE, readBaseline, scanUiChinese } from '../../../ci/ui-chinese-ratchet.mjs'
import { RUST_BASELINE, RUST_BASELINE_GIT, rustChineseLines, scanRustChinese } from '../../../ci/rust-chinese-ratchet.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const entries = readAllowlist()
const ACP = 'app/src-tauri/src/bridge/engines/acp_approvals.rs'
const PARTNER = 'app/src-tauri/src/bridge/partner_ops.rs'

test('#6549 白名單形狀：檔案＋整行字串＋理由、排序、不重複，第一批四筆在', () => {
  assert.deepEqual(allowlistShapeErrors(entries), [])
  assert.equal(entries.filter(e => e.file === ACP).length, 3)
  assert.ok(entries.some(e => e.file === PARTNER && e.text.includes('HANDOFF_SUBDIR')))
  for (const e of entries) assert.ok(e.reason.trim().length >= 10, `${e.file} 的理由太短`)
})

test('#6549 白名單裡的行不算數：兩支棘輪掃描都扣掉，基準跟著降', () => {
  const rust = scanRustChinese()
  const ui = scanUiChinese()
  assert.deepEqual(rust.allowlistErrors, [])
  assert.deepEqual(ui.allowlistErrors, [])
  const baseline = readBaseline(RUST_BASELINE)
  for (const file of [ACP, PARTNER]) {
    const raw = rustChineseLines(fs.readFileSync(path.join(repoRoot, file), 'utf8')).length
    const listed = entries.filter(e => e.file === file).length
    assert.equal(rust.files[file], raw - listed, `${file} 白名單 ${listed} 行要扣掉`)
    assert.equal(baseline[file], raw - listed, `${file} 基準要跟著降到扣掉白名單後的行數`)
  }
})

test('#6549 自證：多加一筆沒降基準紅、降了綠；程式裡沒有那句紅；重複與沒理由紅', () => {
  const line = 'const KEY = "交接"'
  const added = [{ file: 'app/ui/a.mjs', text: line, reason: '比對用的關鍵字，不是顯示句' }]
  assert.deepEqual(applyAllowlist(added, { 'app/ui/a.mjs': [line, 'const s = "確定"'] }, f => f.startsWith('app/ui/')),
    { files: { 'app/ui/a.mjs': 1 }, errors: [] })
  assert.match(applyAllowlist(added, { 'app/ui/a.mjs': ['const s = "確定"'] }, f => f.startsWith('app/ui/')).errors[0], /已經沒有這一行/)
  assert.match(applyAllowlist(added, {}, f => f.startsWith('app/ui/')).errors[0], /已經沒有這一行/)
  assert.match(allowlistShapeErrors([...added, ...added])[0], /重複登記/)
  assert.match(allowlistShapeErrors([{ file: 'app/ui/a.mjs', text: line, reason: '' }])[0], /要寫 reason/)
  assert.equal(allowlistBaselineErrors([], added, { 'app/ui/a.mjs': 2 }, { 'app/ui/a.mjs': 2 }).length, 1)
  assert.deepEqual(allowlistBaselineErrors([], added, { 'app/ui/a.mjs': 2 }, { 'app/ui/a.mjs': 1 }), [])
  assert.deepEqual(addedAllowlistEntries(added, added), [])
})

test('#6549 自證：改 text、換 file 淨額不變綠；真的多一筆仍紅', () => {
  const base = [{ file: 'app/ui/a.mjs', text: 'const K = "核准"', reason: '比對用的關鍵字，不是顯示句' }]
  const edited = [{ file: 'app/ui/a.mjs', text: 'const K = "核准|同意"', reason: '比對用的關鍵字，不是顯示句' }]
  assert.deepEqual(allowlistBaselineErrors(base, edited, { 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 5 }), [])
  const moved = [{ file: 'app/ui/b.mjs', text: 'const K = "核准"', reason: '比對用的關鍵字，不是顯示句' }]
  assert.deepEqual(allowlistBaselineErrors(base, moved, { 'app/ui/a.mjs': 5 }, { 'app/ui/b.mjs': 5 }), [])
  const extra = [...base, { file: 'app/ui/a.mjs', text: 'const K2 = "拒絕"', reason: '比對用的關鍵字，不是顯示句' }]
  assert.equal(allowlistBaselineErrors(base, extra, { 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 5 }).length, 1)
  assert.deepEqual(allowlistBaselineErrors(base, extra, { 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 4 }), [])
  const swapped = [{ file: 'app/ui/b.mjs', text: 'const K2 = "拒絕"', reason: '比對用的關鍵字，不是顯示句' }]
  assert.equal(allowlistBaselineErrors(base, swapped, { 'app/ui/a.mjs': 5 }, { 'app/ui/b.mjs': 5 }).length, 1)
})

test('#6549 白名單只准照規矩增減：比 PR base 多的每一筆，基準都已同 PR 降下來', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  const baseEntries = existsAt(root, ref, ALLOWLIST_GIT) ? JSON.parse(showAt(root, ref, ALLOWLIST_GIT)).entries : []
  const baseBaseline = {
    ...(existsAt(root, ref, 'app/test/golden/ui-chinese-baseline.json')
      ? JSON.parse(showAt(root, ref, 'app/test/golden/ui-chinese-baseline.json')).files : {}),
    ...(existsAt(root, ref, RUST_BASELINE_GIT) ? JSON.parse(showAt(root, ref, RUST_BASELINE_GIT)).files : {}),
  }
  const headBaseline = { ...readBaseline(BASELINE), ...readBaseline(RUST_BASELINE) }
  assert.deepEqual(allowlistBaselineErrors(baseEntries, entries, baseBaseline, headBaseline), [])
})
