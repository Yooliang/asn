import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { STALE_ITEM, changedFiles, evaluate, hunkRanges, isPurePack, parseChecklist, staleCommentCheck, staleCommentInput } from '../../../ci/pr-checklist.mjs'
import { COMMENT_BASELINE_GIT, commentBaselineText, commentLines, scanComments } from '../../../ci/comment-lines.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const realBaseline = JSON.parse(fs.readFileSync(path.join(root, COMMENT_BASELINE_GIT), 'utf8')).files
const COMMENTED = '.github/actions/asn-node-setup/action.yml'
const OTHER = 'ci/css-orphans.mjs'
const CLEAN = 'ci/scope.mjs'

const real = file => fs.readFileSync(path.join(root, file), 'utf8')
const bodyFive = [
  '## 說明', '改了一個檔', '', '## 必填檢查',
  '- [x] **手機和電腦一起改了嗎？** 說明：沒有畫面改動，只有守門腳本',
  '- [x] **測試用的是真資料或真路徑嗎？** 說明：用倉內真檔案與真的 git 歷史',
  '- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：pr-checklist-stale-comments-4023',
  '- [x] **有新增的共用東西嗎？** 說明：無',
  '- [x] **這張少做了什麼？** 說明：無',
  '', '## 復發單號', '不是復發：新功能', '',
].join('\n')
const sixth = text => `- [x] **改到的檔有舊註釋要核查嗎？** 說明：${text}\n`
const withSixth = text => bodyFive.replace('\n## 復發單號', `${sixth(text)}\n## 復發單號`)
const FILLED = withSixth('核查了 ci/css-orphans.mjs 第 37、39、42、45 行附近，刪了 4 行，沒有要搬走的資訊')
const FILLED_YAML = withSixth('核查了 .github/actions/asn-node-setup/action.yml 的註釋，刪了 1 行，沒有要搬走的資訊')

function makeRepo(setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prck-stale-'))
  const g = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text) }
  g('init', '-q', '-b', 'main')
  for (const f of [COMMENTED, OTHER, CLEAN]) put(f, real(f))
  if (setup !== 'no-baseline') put(COMMENT_BASELINE_GIT, commentBaselineText(scanComments(dir)))
  g('add', '-A')
  g('commit', '-q', '-m', 'base')
  g('update-ref', 'refs/remotes/origin/main', 'main')
  g('checkout', '-q', '-b', 'work')
  const commit = () => { g('add', '-A'); g('commit', '-q', '-m', 'work') }
  const rebaseline = () => put(COMMENT_BASELINE_GIT, commentBaselineText(scanComments(dir)))
  const evalWith = (body, headRef = 'work') => {
    const { files, added } = changedFiles('origin/main', dir)
    const comments = staleCommentInput('origin/main', files, dir)
    const pack = isPurePack('origin/main', headRef, dir)
    return { files, pack, res: evaluate({ title: '改一個檔', number: 9, body, headRef, labels: [], files, added, comments, pack }) }
  }
  const makePack = (name = 'pack/auto-20261214-000000') => {
    g('checkout', '-q', '-b', name, 'main')
    g('merge', '-q', '--no-ff', '-m', 'Merge pull request #1 from work', 'work')
    return name
  }
  const advanceMain = edit => {
    g('checkout', '-q', 'main')
    edit()
    g('add', '-A')
    g('commit', '-q', '-m', 'main moved')
    g('update-ref', 'refs/remotes/origin/main', 'main')
    g('checkout', '-q', 'work')
  }
  const baselineWith = patch => put(COMMENT_BASELINE_GIT, commentBaselineText({ ...JSON.parse(fs.readFileSync(path.join(dir, COMMENT_BASELINE_GIT), 'utf8')).files, ...patch }))
  return { dir, g, put, commit, makePack, rebaseline, advanceMain, baselineWith, evalWith, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

const INSERT_AFTER = 38
const NEAR = [37, 39, 42, 45]
const FAR = [64, 227]
const FAR_EDIT_AFTER = 240
const ADD = 'export const touched4023 = 1'
const editOther = ({ after, drop = [] }) => real(OTHER).split('\n').flatMap((l, i) => {
  if (drop.includes(i + 1)) return []
  return i + 1 === after ? [l, ADD] : [l]
}).join('\n')
const nearOnly = () => editOther({ after: INSERT_AFTER })
const nearCleaned = () => editOther({ after: INSERT_AFTER, drop: NEAR })
const farOnly = () => editOther({ after: FAR_EDIT_AFTER })
const stripYamlComments = text => text.replace(/[ \t]*#.*$/gm, '')
const commentLineNumbers = text => commentLines(text, 'js').map(r => r.line)

test('#4023 測試用的檔案真的在基準檔裡有註釋，乾淨的那個不在；附近與遠處的註釋行號是掃描器數出來的', () => {
  assert.ok(realBaseline[COMMENTED] > 0)
  assert.ok(realBaseline[OTHER] > 0)
  assert.equal(realBaseline[CLEAN], undefined)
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

test('#4023 附近的註釋清掉、基準檔手改同步、第六項有填：綠；遠處的舊註釋還在，基準檔數字只少了清掉的那幾行', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
    r.commit()
    const ok = r.evalWith(FILLED)
    assert.deepEqual(ok.files.sort(), [COMMENT_BASELINE_GIT, OTHER].sort())
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
    assert.ok(ok.res.lines.some(l => l.startsWith('- ✅ 改到的檔有舊註釋：核查 1 個檔')))
    const left = commentLineNumbers(fs.readFileSync(path.join(r.dir, OTHER), 'utf8'))
    assert.equal(left.length, realBaseline[OTHER] - NEAR.length)
    assert.ok(left.length > 40)
  } finally { r.done() }
})

test('#4023 附近清掉了但基準檔沒同步（還記著舊數字）：紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.commit()
    const res = r.evalWith(FILLED).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('基準檔沒同步') && e.includes(OTHER)), res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 附近原本有舊註釋、清掉了也同步了，但第六項沒填：紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
    r.commit()
    const res = r.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('說明裡沒有這一項')), res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 附近還有註釋，但這張 PR 的基準檔已把該檔拿掉：照樣紅（不能只看基準檔還記不記著）', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearOnly())
    const base = { ...realBaseline }
    delete base[OTHER]
    r.put(COMMENT_BASELINE_GIT, commentBaselineText(base))
    r.commit()
    const res = r.evalWith(FILLED).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('還有註釋沒清掉') && e.includes(OTHER)), res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 基準檔的數字比目標分支多：紅（新增有註釋的檔、已有的檔數字往上加，都算）', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, farOnly())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] + 1 })
    r.commit()
    const up = r.evalWith(bodyFive).res
    assert.equal(up.pass, false)
    assert.ok(up.errors.some(e => e.includes('只准減少') && e.includes(OTHER)), up.errors.join('\n'))
  } finally { r.done() }
  const added = makeRepo()
  try {
    added.put('ci/new-with-comment-4023.mjs', '// 新加的註釋\nexport const a = 1\n')
    added.rebaseline()
    added.commit()
    const res = added.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('只准減少') && e.includes('ci/new-with-comment-4023.mjs')), res.errors.join('\n'))
  } finally { added.done() }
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

test('#4023 整個檔只有一條註釋、刪掉並拿掉基準檔那一筆：綠', () => {
  const r = makeRepo()
  try {
    r.put(COMMENTED, stripYamlComments(real(COMMENTED)))
    r.commit()
    const stale = r.evalWith(FILLED_YAML).res
    assert.equal(stale.pass, false)
    assert.ok(stale.errors.some(e => e.includes('基準檔沒同步')), stale.errors.join('\n'))
    r.rebaseline()
    r.commit()
    const ok = r.evalWith(FILLED_YAML)
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 目標分支在分叉之後又改了基準檔：一律拿分叉點（merge-base）那一版比，不看目標分支現在的頭', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
    r.commit()
    r.advanceMain(() => r.baselineWith({ [OTHER]: 1 }))
    const ok = r.evalWith(FILLED)
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
    assert.equal(ok.res.lines.some(l => l.includes('只准減少')), false)
  } finally { r.done() }
  const raised = makeRepo()
  try {
    raised.put(OTHER, farOnly())
    raised.baselineWith({ [OTHER]: realBaseline[OTHER] + 3 })
    raised.commit()
    raised.advanceMain(() => raised.baselineWith({ [OTHER]: realBaseline[OTHER] + 5 }))
    const res = raised.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('只准減少') && e.includes(`${realBaseline[OTHER]} 增為 ${realBaseline[OTHER] + 3}`)), res.errors.join('\n'))
  } finally { raised.done() }
})

test('#4023 舊的 PR 說明沒有第六項：改的地方附近沒有舊註釋照樣綠，動到了就紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, farOnly())
    r.commit()
    assert.equal(r.evalWith(bodyFive).res.pass, true)
    r.put(OTHER, nearCleaned())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
    r.commit()
    const res = r.evalWith(bodyFive).res
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes('說明裡沒有這一項')))
  } finally { r.done() }
})

test('#4023 刪掉整個有註釋的檔、或目標分支還沒有基準檔：不用填', () => {
  const r = makeRepo()
  try {
    r.g('rm', '-q', COMMENTED)
    r.commit()
    const { files, res } = r.evalWith(bodyFive)
    assert.ok(files.includes(COMMENTED))
    assert.equal(res.pass, true, res.errors.join('\n'))
  } finally { r.done() }
  const none = makeRepo('no-baseline')
  try {
    none.put(OTHER, nearOnly())
    none.put(COMMENT_BASELINE_GIT, commentBaselineText({}))
    none.commit()
    assert.equal(none.evalWith(bodyFive).res.pass, true)
  } finally { none.done() }
})

test('#4023 沒給基準資料（本機與測試直接呼叫）：不看第六項，不影響其他項目', () => {
  const res = evaluate({ title: 'x', body: bodyFive, headRef: 'work', files: [OTHER] })
  assert.equal(res.pass, true)
  assert.ok(res.lines.every(l => !l.includes('舊註釋')))
  assert.equal(staleCommentCheck({ files: [OTHER], body: bodyFive }).skipped, true)
})

test('#4023 免檢查表的 PR 不看第六項', () => {
  const res = evaluate({ title: 'docs', body: '', headRef: 'x', labels: ['免檢查表'], files: ['docs/a.md'], comments: { baseBaseline: realBaseline, headBaseline: realBaseline, counts: {}, near: {} } })
  assert.equal(res.pass, true)
})

test('#4023 直接執行 ci/pr-checklist.mjs 吃事件檔：附近沒清紅、清完同步綠', () => {
  const r = makeRepo()
  const run = body => {
    const ev = path.join(r.dir, '..', `${path.basename(r.dir)}-event.json`)
    fs.writeFileSync(ev, JSON.stringify({ pull_request: { number: 9, title: '改一個檔', body, labels: [], base: { ref: 'main' }, head: { ref: 'work' } } }))
    try {
      return spawnSync(process.execPath, [path.join(root, 'ci', 'pr-checklist.mjs')], { cwd: r.dir, env: { ...process.env, GITHUB_EVENT_PATH: ev, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' })
    } finally { fs.rmSync(ev, { force: true }) }
  }
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const red = run(FILLED)
    assert.equal(red.status, 1, red.stdout)
    assert.ok(red.stdout.includes('還有註釋沒清掉'))
    r.put(OTHER, nearCleaned())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
    r.commit()
    const green = run(FILLED)
    assert.equal(green.status, 0, green.stdout)
    assert.ok(green.stdout.includes('改到的檔有舊註釋：核查 1 個檔'))
  } finally { r.done() }
})

const MERGE_BODY = [
  '## 說明', '合併包：下面每張都已各自簽核、自己的檢查全綠。', '', '## 必填檢查',
  '- [x] **手機和電腦一起改了嗎？** 說明：各張 PR 各自寫明並審過，這張只把它們併在一起',
  '- [x] **測試用的是真資料或真路徑嗎？** 說明：各張 PR 各自的測試，這裡整包再跑一次',
  '- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：見各張 PR 的說明，這張沒有新增測試',
  '- [x] **有新增的共用東西嗎？** 說明：無',
  '- [x] **這張少做了什麼？** 說明：無',
  '', '## 復發單號', '不是復發：這是合併包，各張是不是復發由各自的 PR 檢查過', '',
].join('\n')

const memberCleaned = r => {
  r.put(OTHER, nearCleaned())
  r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
  r.commit()
}

test('#4023 合併包（pack/ 分支、只有合併提交）：成員已清掉附近的註釋，合併包說明沒有第六項也綠；同樣的內容換成一般分支就紅', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    assert.equal(r.evalWith(MERGE_BODY).res.pass, false)
    const name = r.makePack()
    const ok = r.evalWith(MERGE_BODY, name)
    assert.equal(ok.pack, true)
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
    assert.ok(ok.res.lines.some(l => l.includes('合併包只有合併提交')), ok.res.lines.join('\n'))
    assert.equal(r.evalWith(MERGE_BODY, 'feat/pack-like').res.pass, false)
  } finally { r.done() }
})

test('#4023 合併包只認「分支名 pack/ 開頭、且首條線上全是合併提交」：名字像、但中間夾了一個直接改程式的提交，照樣要第六項', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    const name = r.makePack()
    r.put(CLEAN, `${real(CLEAN)}\nexport const sneaked4023 = 1\n`)
    r.commit()
    const res = r.evalWith(MERGE_BODY, name)
    assert.equal(res.pack, false)
    assert.equal(res.res.pass, false)
    assert.ok(res.res.errors.some(e => e.includes('說明裡沒有這一項')), res.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 合併包只免第六項的填寫：附近還有沒清的註釋、基準檔沒同步照樣紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const stale = r.evalWith(MERGE_BODY, r.makePack())
    assert.equal(stale.pack, true)
    assert.equal(stale.res.pass, false)
    assert.ok(stale.res.errors.some(e => e.includes('還有註釋沒清掉') && e.includes(OTHER)), stale.res.errors.join('\n'))
    assert.ok(stale.res.errors.every(e => !e.includes('說明裡沒有這一項')))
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
    r.baselineWith({ [OTHER]: realBaseline[OTHER] - 1 })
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
