import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { changedFiles, evaluate, isPurePack, staleCommentInput } from '../../../ci/pr-checklist.mjs'
import { COMMENT_BASELINE_GIT, commentBaselineText, commentLines, scanComments } from '../../../ci/comment-lines.mjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const realBaseline = JSON.parse(fs.readFileSync(path.join(root, COMMENT_BASELINE_GIT), 'utf8')).files
export const COMMENTED = '.github/actions/asn-node-setup/action.yml'
export const OTHER = 'ci/css-orphans.mjs'
export const CLEAN = 'ci/scope.mjs'

export const real = file => fs.readFileSync(path.join(root, file), 'utf8')
export const bodyFive = [
  '## 說明', '改了一個檔', '', '## 必填檢查',
  '- [x] **手機和電腦一起改了嗎？** 說明：沒有畫面改動，只有守門腳本',
  '- [x] **測試用的是真資料或真路徑嗎？** 說明：用倉內真檔案與真的 git 歷史',
  '- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：pr-checklist-stale-comments-4023',
  '- [x] **有新增的共用東西嗎？** 說明：無',
  '- [x] **這張少做了什麼？** 說明：無',
  '', '## 復發單號', '不是復發：新功能', '',
].join('\n')
export const sixth = text => `- [x] **改到的檔有舊註釋要核查嗎？** 說明：${text}\n`
export const withSixth = text => bodyFive.replace('\n## 復發單號', `${sixth(text)}\n## 復發單號`)
export const FILLED = withSixth('核查了 ci/css-orphans.mjs 第 37、39、42、45 行附近，刪了 4 行，沒有要搬走的資訊')
export const FILLED_YAML = withSixth('核查了 .github/actions/asn-node-setup/action.yml 的註釋，刪了 1 行，沒有要搬走的資訊')

export function makeRepo(setup) {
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
  const evalWith = (body, headRef = 'work', tip) => {
    const { files, added } = changedFiles('origin/main', dir)
    const comments = staleCommentInput('origin/main', files, dir)
    const pack = isPurePack('origin/main', headRef, dir, tip)
    return { files, pack, res: evaluate({ title: '改一個檔', number: 9, body, headRef, labels: [], files, added, comments, pack }) }
  }
  const makePack = (name = 'pack/auto-20261214-000000') => {
    g('checkout', '-q', '-b', name, 'main')
    g('merge', '-q', '--no-ff', '-m', 'Merge pull request #1 from work', 'work')
    return name
  }
  const synth = prBranch => {
    const tip = g('rev-parse', prBranch).trim()
    const baseSha = g('rev-parse', 'main').trim()
    g('checkout', '-q', '--detach', 'main')
    g('merge', '-q', '--no-ff', '-m', `Merge ${tip} into ${baseSha}`, tip)
    return { tip, baseSha, merge: g('rev-parse', 'HEAD').trim() }
  }
  const runEvent = (body, { headRef, headSha, baseSha } = {}) => {
    const ev = path.join(dir, '..', `${path.basename(dir)}-event.json`)
    fs.writeFileSync(ev, JSON.stringify({ pull_request: { number: 9, title: '改一個檔', body, labels: [], base: { ref: 'main', sha: baseSha }, head: { ref: headRef ?? 'work', sha: headSha } } }))
    try {
      return spawnSync(process.execPath, [path.join(root, 'ci', 'pr-checklist.mjs')], { cwd: dir, env: { ...process.env, GITHUB_EVENT_PATH: ev, GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' })
    } finally { fs.rmSync(ev, { force: true }) }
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
  return { dir, g, put, commit, makePack, synth, runEvent, rebaseline, advanceMain, baselineWith, evalWith, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

export const INSERT_AFTER = 38
export const NEAR = [37, 39, 42, 45]
export const FAR = [64, 227]
export const FAR_EDIT_AFTER = 240
export const ADD = 'export const touched4023 = 1'
export const editOther = ({ after, drop = [] }) => real(OTHER).split('\n').flatMap((l, i) => {
  if (drop.includes(i + 1)) return []
  return i + 1 === after ? [l, ADD] : [l]
}).join('\n')
export const nearOnly = () => editOther({ after: INSERT_AFTER })
export const nearCleaned = () => editOther({ after: INSERT_AFTER, drop: NEAR })
export const farOnly = () => editOther({ after: FAR_EDIT_AFTER })
export const stripYamlComments = text => text.replace(/[ \t]*#.*$/gm, '')
export const commentLineNumbers = text => commentLines(text, 'js').map(r => r.line)

export const MERGE_BODY = [
  '## 說明', '合併包：下面每張都已各自簽核、自己的檢查全綠。', '', '## 必填檢查',
  '- [x] **手機和電腦一起改了嗎？** 說明：各張 PR 各自寫明並審過，這張只把它們併在一起',
  '- [x] **測試用的是真資料或真路徑嗎？** 說明：各張 PR 各自的測試，這裡整包再跑一次',
  '- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：見各張 PR 的說明，這張沒有新增測試',
  '- [x] **有新增的共用東西嗎？** 說明：無',
  '- [x] **這張少做了什麼？** 說明：無',
  '', '## 復發單號', '不是復發：這是合併包，各張是不是復發由各自的 PR 檢查過', '',
].join('\n')

export const memberCleaned = r => {
  r.put(OTHER, nearCleaned())
  r.baselineWith({ [OTHER]: realBaseline[OTHER] - NEAR.length })
  r.commit()
}
