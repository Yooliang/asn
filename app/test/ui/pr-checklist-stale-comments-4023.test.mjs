import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { STALE_ITEM, changedFiles, evaluate, parseChecklist, staleCommentCheck, staleCommentInput } from '../../../ci/pr-checklist.mjs'
import { COMMENT_BASELINE_GIT, commentBaselineText, scanComments } from '../../../ci/comment-lines.mjs'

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
const FILLED = withSixth('逐條核查了 .github/actions/asn-node-setup/action.yml，刪了 1 行，沒有要搬走的資訊')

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
  const evalWith = body => {
    const { files, added } = changedFiles('origin/main', dir)
    const comments = staleCommentInput('origin/main', files, dir)
    return { files, res: evaluate({ title: '改一個檔', number: 9, body, headRef: 'work', labels: [], files, added, comments }) }
  }
  return { dir, g, put, commit, rebaseline, evalWith, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

const stripYamlComments = text => text.replace(/[ \t]*#.*$/gm, '')

test('#4023 測試用的檔案真的在基準檔裡有註釋，乾淨的那個不在', () => {
  assert.ok(realBaseline[COMMENTED] > 0)
  assert.ok(realBaseline[OTHER] > 0)
  assert.equal(realBaseline[CLEAN], undefined)
})

test('#4023 範本有第六項，關鍵字與檢查程式一致；第六項沒填、舊說明沒有第六項，都不影響沒動到舊註釋的 PR', () => {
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

test('#4023 動到基準檔裡有註釋的檔、沒填第六項：紅，訊息寫出檔名與做法', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, `${real(OTHER)}\nexport const touched4023 = 1\n`)
    r.commit()
    const { res } = r.evalWith(bodyFive)
    assert.equal(res.pass, false)
    assert.ok(res.errors.some(e => e.includes(OTHER) && e.includes('說明裡沒有這一項')), res.errors.join('\n'))
    assert.ok(res.errors.some(e => e.includes('舊註釋沒清光') && e.includes(OTHER)), res.errors.join('\n'))
    assert.ok(res.errors.every(e => e.includes('node ci/comment-lines.mjs --update')))
  } finally { r.done() }
})

test('#4023 填了第六項但檔裡還有註釋：紅；只填「無」或範本的「…」也不算填', () => {
  const r = makeRepo()
  try {
    r.put(COMMENTED, `${real(COMMENTED)}\n# 又一行\n`)
    r.commit()
    const filled = r.evalWith(FILLED).res
    assert.equal(filled.pass, false)
    assert.ok(filled.errors.every(e => e.includes('舊註釋沒清光')), filled.errors.join('\n'))
    for (const text of ['無', '…']) {
      const res = r.evalWith(withSixth(text)).res
      assert.ok(res.errors.some(e => e.includes('PR 說明的「改到的檔有舊註釋要核查嗎」')), res.errors.join('\n'))
    }
  } finally { r.done() }
})

test('#4023 檔裡的註釋刪光了、但基準檔還記著：紅；基準檔也拿掉：綠', () => {
  const r = makeRepo()
  try {
    r.put(COMMENTED, stripYamlComments(real(COMMENTED)))
    r.commit()
    const stale = r.evalWith(FILLED).res
    assert.equal(stale.pass, false)
    assert.ok(stale.errors[0].includes('基準檔還記'), stale.errors.join('\n'))
    r.rebaseline()
    r.commit()
    const ok = r.evalWith(FILLED)
    assert.deepEqual(ok.files.sort(), [COMMENT_BASELINE_GIT, COMMENTED].sort())
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
    assert.ok(ok.res.lines.some(l => l.startsWith('- ✅ 改到的檔有舊註釋：核查 1 個檔')))
  } finally { r.done() }
})

test('#4023 舊的 PR 說明沒有第六項：沒動到舊註釋照樣綠，動到了就紅', () => {
  const r = makeRepo()
  try {
    r.put(CLEAN, `${real(CLEAN)}\nexport const touched4023 = 1\n`)
    r.commit()
    assert.equal(r.evalWith(bodyFive).res.pass, true)
    r.put(COMMENTED, stripYamlComments(real(COMMENTED)))
    r.rebaseline()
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
    none.put(OTHER, `${real(OTHER)}\nexport const touched4023 = 1\n`)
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
  const res = evaluate({ title: 'docs', body: '', headRef: 'x', labels: ['免檢查表'], files: ['docs/a.md'], comments: { baseBaseline: realBaseline, headBaseline: realBaseline, counts: {} } })
  assert.equal(res.pass, true)
})

test('#4023 直接執行 ci/pr-checklist.mjs 吃事件檔：沒清光紅、清光綠', () => {
  const r = makeRepo()
  const run = body => {
    const ev = path.join(r.dir, '..', `${path.basename(r.dir)}-event.json`)
    fs.writeFileSync(ev, JSON.stringify({ pull_request: { number: 9, title: '改一個檔', body, labels: [], base: { ref: 'main' }, head: { ref: 'work' } } }))
    try {
      return spawnSync(process.execPath, [path.join(root, 'ci', 'pr-checklist.mjs')], { cwd: r.dir, env: { ...process.env, GITHUB_EVENT_PATH: ev, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' })
    } finally { fs.rmSync(ev, { force: true }) }
  }
  try {
    r.put(COMMENTED, `${real(COMMENTED)}\n# 又一行\n`)
    r.commit()
    const red = run(FILLED)
    assert.equal(red.status, 1, red.stdout)
    assert.ok(red.stdout.includes('舊註釋沒清光'))
    r.put(COMMENTED, stripYamlComments(real(COMMENTED)))
    r.rebaseline()
    r.commit()
    const green = run(FILLED)
    assert.equal(green.status, 0, green.stdout)
    assert.ok(green.stdout.includes('改到的檔有舊註釋：核查 1 個檔'))
  } finally { r.done() }
})
