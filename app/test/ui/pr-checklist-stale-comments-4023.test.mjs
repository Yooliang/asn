import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { STALE_ITEM, evaluate, hunkRanges, parseChecklist, staleCommentCheck } from '../../../ci/pr-checklist.mjs'
import { commentLines } from '../../../ci/comment-lines.mjs'
import { root, realCount, COMMENTED, OTHER, CLEAN, real, bodyFive, withSixth, FILLED, FILLED_YAML, makeRepo, INSERT_AFTER, NEAR, FAR, FAR_EDIT_AFTER, nearOnly, nearCleaned, farOnly, stripYamlComments, commentLineNumbers } from '../helpers/pr-checklist-stale-repo.mjs'

test('#4023 測試用的檔案真的有註釋，乾淨的那個沒有；附近與遠處的註釋行號是掃描器數出來的', () => {
  assert.ok(realCount(COMMENTED) > 0)
  assert.ok(realCount(OTHER) > 0)
  assert.equal(realCount(CLEAN), 0)
  const rows = commentLineNumbers(real(OTHER))
  for (const n of [...NEAR, ...FAR]) assert.ok(rows.includes(n), `第 ${n} 行應該是註釋`)
  for (const n of [INSERT_AFTER, FAR_EDIT_AFTER, FAR_EDIT_AFTER + 1, FAR_EDIT_AFTER + 3]) assert.ok(!rows.includes(n), `第 ${n} 行不該是註釋`)
  assert.ok(!rows.some(n => n > FAR[1] && n < FAR_EDIT_AFTER + 4))
})

test('#4023 「附近」＝同一個差異區塊含上下各 3 行：用真的 git 差異算行號範圍', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const diff = r.g('diff', '-U3', '--no-renames', 'origin/main...HEAD', '--', OTHER)
    assert.deepEqual(hunkRanges(diff), { before: [[36, 41]], after: [[36, 42]] })
    r.put(OTHER, real(OTHER).split('\n').filter((_, i) => i + 1 !== 100).join('\n'))
    r.commit()
    const deleted = r.g('diff', '-U3', '--no-renames', 'origin/main...HEAD', '--', OTHER)
    const { after } = hunkRanges(deleted)
    assert.ok(after.some(([lo, hi]) => lo <= 99 && hi >= 99 && hi - lo >= 5), JSON.stringify(after))
  } finally { r.done() }
})

test('#4023 範本有第六項，關鍵字與檢查程式一致；第六項沒填、舊說明沒有第六項，都不影響改的地方附近沒有舊註釋的 PR', () => {
  const template = fs.readFileSync(path.join(root, '.github', 'pull_request_template.md'), 'utf8')
  assert.ok(template.includes(STALE_ITEM.key))
  const parsed = parseChecklist(template, [STALE_ITEM])[0]
  assert.equal(parsed.found, true)
  assert.equal(parsed.ok, false)
  const r = makeRepo()
  try {
    r.put(CLEAN, `${real(CLEAN)}\nexport const touched4023 = 1\n`)
    r.commit()
    const { files, res } = r.evalWith(bodyFive)
    assert.deepEqual(files, [CLEAN])
    assert.equal(res.pass, true, res.errors.join('\n'))
    assert.equal(r.evalWith(`${bodyFive}\n- [ ] **改到的檔有舊註釋要核查嗎？** 說明：…\n`).res.pass, true)
  } finally { r.done() }
})

test('#4023 同一個檔、改的地方在遠處：遠處還有舊註釋也不擋，第六項不用填', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, farOnly())
    r.commit()
    const { files, res } = r.evalWith(bodyFive)
    assert.deepEqual(files, [OTHER])
    assert.equal(res.pass, true, res.errors.join('\n'))
    assert.ok(commentLineNumbers(fs.readFileSync(path.join(r.dir, OTHER), 'utf8')).length > 40)
  } finally { r.done() }
})

test('#4023 改到的行附近有舊註釋、沒清也沒填第六項：紅，訊息寫出檔名、行號與做法', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const { res } = r.evalWith(bodyFive)
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes(OTHER) && e.includes('說明裡沒有這一項')), res.errors.join('\n'))
    assert.ok(res.errors.some(e => e.includes('還有註釋沒清掉') && e.includes(OTHER) && e.includes('第 37、40 行')), res.errors.join('\n'))
    assert.ok(res.errors.every(e => e.includes('怎麼辦')))
  } finally { r.done() }
})

test('#4023 填了第六項但附近還有註釋：紅；只填「無」或範本的「…」也不算填', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const filled = r.evalWith(FILLED).res
    assert.equal(filled.pass, false)
    assert.ok(filled.errors.every(e => e.includes('還有註釋沒清掉')), filled.errors.join('\n'))
    for (const text of ['無', '…']) {
      const res = r.evalWith(withSixth(text)).res
      assert.ok(res.errors.some(e => e.includes('PR 說明的「改到的檔有舊註釋要核查嗎」')), res.errors.join('\n'))
    }
  } finally { r.done() }
})

test('#4023 附近的註釋清掉、第六項有填：綠；遠處的舊註釋還在，只少了清掉的那幾行', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.commit()
    const ok = r.evalWith(FILLED)
    assert.deepEqual(ok.files, [OTHER])
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
    assert.ok(ok.res.lines.some(l => l.startsWith('- ✅ 改到的檔有舊註釋：核查 1 個檔')))
    const left = commentLineNumbers(fs.readFileSync(path.join(r.dir, OTHER), 'utf8'))
    assert.equal(left.length, realCount(OTHER) - NEAR.length)
    assert.ok(left.length > 40)
  } finally { r.done() }
})

test('#4157 附近清掉了、沒動任何基準檔：綠，訊息與做法也不再叫人改基準檔', () => {
  const r = makeRepo()
  try {
    r.put('app/test/golden/comment-lines-baseline.json', JSON.stringify({ files: { [OTHER]: realCount(OTHER) } }))
    r.commit()
    r.g('update-ref', 'refs/remotes/origin/main', 'HEAD')
    r.put(OTHER, nearCleaned())
    r.commit()
    const { files, res } = r.evalWith(FILLED)
    assert.deepEqual(files, [OTHER])
    assert.equal(res.pass, true, res.errors.join('\n'))
    const red = r.evalWith(bodyFive).res
    assert.ok(red.errors.length > 0)
    assert.ok(red.errors.every(e => !e.includes('基準檔') && !e.includes('--update')), red.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 附近原本有舊註釋、清掉了也同步了，但第六項沒填：紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.commit()
    const res = r.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('說明裡沒有這一項')), res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 新增的檔沒有舊註釋：沒有註釋的新檔不用填第六項', () => {
  const r = makeRepo()
  try {
    r.put('ci/new-clean-4023.mjs', 'export const a = 1\n')
    r.commit()
    const { files, res } = r.evalWith(bodyFive)
    assert.deepEqual(files, ['ci/new-clean-4023.mjs'])
    assert.equal(res.pass, true, res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 整個檔只有一條註釋、刪掉：綠', () => {
  const r = makeRepo()
  try {
    r.put(COMMENTED, stripYamlComments(real(COMMENTED)))
    r.commit()
    const ok = r.evalWith(FILLED_YAML)
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 目標分支在分叉之後又改了別的檔：一律拿分叉點（merge-base）比，不看目標分支現在的頭', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.commit()
    r.advanceMain(() => r.put(CLEAN, `${real(CLEAN)}export const later4023 = 1\n`))
    const ok = r.evalWith(FILLED)
    assert.deepEqual(ok.files, [OTHER])
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 舊的 PR 說明沒有第六項：改的地方附近沒有舊註釋照樣綠，動到了就紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, farOnly())
    r.commit()
    assert.equal(r.evalWith(bodyFive).res.pass, true)
    r.put(OTHER, nearCleaned())
    r.commit()
    const res = r.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('說明裡沒有這一項')))
  } finally { r.done() }
})

test('#4023 刪掉整個有註釋的檔：不用填', () => {
  const r = makeRepo()
  try {
    r.g('rm', '-q', COMMENTED)
    r.commit()
    const { files, res } = r.evalWith(bodyFive)
    assert.ok(files.includes(COMMENTED))
    assert.equal(res.pass, true, res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 沒給附近的註釋資料（本機與測試直接呼叫）：不看第六項，不影響其他項目', () => {
  const res = evaluate({ title: 'x', body: bodyFive, headRef: 'work', files: [OTHER] })
  assert.equal(res.pass, true)
  assert.ok(res.lines.every(l => !l.includes('舊註釋')))
  assert.equal(staleCommentCheck({ files: [OTHER], body: bodyFive }).skipped, true)
})

test('#4023 免檢查表的 PR 不看第六項', () => {
  const res = evaluate({ title: 'docs', body: '', headRef: 'x', labels: ['免檢查表'], files: ['docs/a.md'], comments: { near: {} } })
  assert.equal(res.pass, true)
})

test('#4023 直接執行 ci/pr-checklist.mjs 吃事件檔：附近沒清紅、清完綠', () => {
  const r = makeRepo()
  const run = body => r.runEvent(body)
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const red = run(FILLED)
    assert.equal(red.status, 1, red.stdout)
    assert.ok(red.stdout.includes('還有註釋沒清掉'))
    r.put(OTHER, nearCleaned())
    r.commit()
    const green = run(FILLED)
    assert.equal(green.status, 0, green.stdout)
    assert.ok(green.stdout.includes('改到的檔有舊註釋：核查 1 個檔'))
  } finally { r.done() }
})

test('#4023 純刪除的區塊：用真的 git -U0 差異，刪除點的範圍含緊鄰的上一行與下一行', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.commit()
    const diff = r.g('diff', '-U0', '--no-renames', 'origin/main...HEAD', '--', OTHER)
    const { after } = hunkRanges(diff)
    const above = NEAR[0] - 1
    assert.ok(after.some(([lo, hi]) => lo <= above && hi >= above + 1), JSON.stringify(after))
    const lines = fs.readFileSync(path.join(r.dir, OTHER), 'utf8').split('\n')
    lines[above - 1] = '// 緊鄰上一行的舊註釋'
    const hit = commentLines(lines.join('\n'), 'js').filter(c => after.some(([lo, hi]) => c.line >= lo && c.line <= hi)).map(c => c.line)
    assert.ok(hit.includes(above), `緊鄰上一行的註釋要在範圍內：${hit.join('、')}`)
  } finally { r.done() }
})

test('#4023 改前與改後行號不同：舊註釋只在改前的範圍裡，也要算進「原本有舊註釋」', () => {
  const r = makeRepo()
  try {
    const T = FAR[1]
    const P = 150
    const pad = Array.from({ length: 10 }, (_, i) => `export const pad4023_${i} = ${i}`)
    const lines = real(OTHER).split('\n').filter((_, i) => i + 1 !== T)
    lines.splice(P, 0, ...pad)
    r.put(OTHER, lines.join('\n'))
    r.commit()
    const diff = r.g('diff', '-U3', '--no-renames', 'origin/main...HEAD', '--', OTHER)
    const { before, after } = hunkRanges(diff)
    const inRanges = (n, ranges) => ranges.some(([lo, hi]) => n >= lo && n <= hi)
    assert.ok(inRanges(T, before) && !inRanges(T, after), JSON.stringify({ before, after }))
    const res = r.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes(OTHER) && e.includes('說明裡沒有這一項')), res.errors.join('\n'))
    assert.equal(r.evalWith(withSixth('核查了 ci/css-orphans.mjs 第 227 行，刪了 1 行，沒有要搬走的資訊')).res.pass, true)
  } finally { r.done() }
})

test('#4023 改名又改到舊註釋附近：照改名前的檔核查', () => {
  const RENAMED = 'ci/css-orphans-moved.mjs'
  const r = makeRepo()
  try {
    r.g('mv', OTHER, RENAMED)
    r.put(RENAMED, nearOnly())
    r.commit()
    const res = r.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('還有註釋沒清掉') && e.includes(RENAMED)), res.errors.join('\n'))
  } finally { r.done() }
  const r2 = makeRepo()
  try {
    r2.g('mv', OTHER, RENAMED)
    r2.put(RENAMED, nearCleaned())
    r2.commit()
    const res = r2.evalWith(withSixth('核查了改名後 ci/css-orphans-moved.mjs 改到的行附近，刪了 4 行，沒有要搬走的資訊')).res
    assert.equal(res.pass, true, res.errors.join('\n'))
  } finally { r2.done() }
})
