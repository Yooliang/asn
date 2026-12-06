// #2817：自動發佈的工作樹依平台擺（電腦版切標籤那個提交、Linux 切最新 origin/main）。
// 用真的 git 倉庫驗（os.tmpdir() 底下的暫存倉庫，用完刪），不假裝 git；auto-publish-daemon.test.mjs 已超過檔案長度上限、不能再長，所以另開這個小檔。
//
// 暫存倉庫的內容取自本倉庫的真檔（兩個發版 workflow、固定的 firebase 版本檔、兩個網站檔）：
// 標籤打在提交 A，之後主線再進提交 B（只多一個無關的檔，workflow 一個位元組都不變）。
// 專用工作樹是同一個倉庫的另一份複製，建在 B 之前，所以一開始 HEAD 與 origin/main 都還在 A，
// 要等 prepareWorktree 的 fetch 才看得到 B（和常駐程式實際遇到的情形一樣）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { prepareWorktree, REPO_ROOT, REQUIRED_DEPS } from '../../../release/auto_publish.mjs'
import { localSignPublish, parseArgs as parseSignArgs } from '../../../release/local_sign_publish.mjs'

const TAG_DESKTOP = 'v9.9.9'
const TAG_LINUX = 'linux-v9.9.9'
const GIT_TEST_FLAGS = ['-c', 'user.name=asn-test', '-c', 'user.email=asn-test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false']
const gitRun = (cwd, args) => {
  const r = spawnSync('git', [...GIT_TEST_FLAGS, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error.message) : '') }
}
const gitOut = (cwd, args) => {
  const r = gitRun(cwd, args)
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失敗：${r.stderr}`)
  return r.stdout
}

function makeReleaseRepo() {
  const tmpBase = path.resolve(os.tmpdir())
  const root = fs.mkdtempSync(path.join(tmpBase, 'asn-prep-2817-'))
  // 只刪自己 mkdtemp 建的那個資料夾，而且路徑一定要直接在暫存資料夾底下
  const cleanup = () => {
    if (path.dirname(path.resolve(root)) !== tmpBase || !path.basename(root).startsWith('asn-prep-2817-')) throw new Error(`拒絕刪除不是自己建的資料夾：${root}`)
    fs.rmSync(root, { recursive: true, force: true })
  }
  try {
    const originDir = path.join(root, 'origin.git')
    const authorDir = path.join(root, 'author')
    const wtDir = path.join(root, 'wt')
    gitOut(root, ['init', '--bare', '-b', 'main', originDir])
    gitOut(root, ['clone', originDir, authorDir])
    gitOut(authorDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
    for (const rel of ['.github/workflows/asn-release.yml', '.github/workflows/asn-release-linux.yml', 'release/FIREBASE_TOOLS_VERSION', 'site/public/index.html', 'site/public/update/latest.json']) {
      const to = path.join(authorDir, ...rel.split('/'))
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.writeFileSync(to, fs.readFileSync(path.join(REPO_ROOT, ...rel.split('/'))))
    }
    fs.writeFileSync(path.join(authorDir, '.gitignore'), 'node_modules/\n')
    gitOut(authorDir, ['add', '-A'])
    gitOut(authorDir, ['commit', '-m', '提交 A：標籤指到這裡'])
    const shaA = gitOut(authorDir, ['rev-parse', 'HEAD']).trim()
    gitOut(authorDir, ['tag', '-a', TAG_DESKTOP, '-m', '電腦版標籤（附註標籤）'])
    gitOut(authorDir, ['tag', TAG_LINUX])
    gitOut(authorDir, ['push', 'origin', 'main', '--tags'])
    gitOut(root, ['clone', originDir, wtDir])
    // 簽章相依：和正式環境的 node_modules 一樣被 .gitignore 擋掉、不進版控
    for (const rel of REQUIRED_DEPS) {
      const to = path.join(wtDir, ...rel.split('/'))
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.writeFileSync(to, '')
    }
    // 標籤打完之後，主線又進了一個提交
    fs.writeFileSync(path.join(authorDir, 'later.txt'), '標籤之後進主線的提交\n')
    gitOut(authorDir, ['add', 'later.txt'])
    gitOut(authorDir, ['commit', '-m', '提交 B：標籤之後主線又進了一個提交'])
    const shaB = gitOut(authorDir, ['rev-parse', 'HEAD']).trim()
    gitOut(authorDir, ['push', 'origin', 'main'])
    const headOf = () => gitOut(wtDir, ['rev-parse', 'HEAD']).trim()
    const prep = (platform, tag) => prepareWorktree({ git: (a) => gitRun(wtDir, a), readFile: (p) => fs.readFileSync(p, 'utf8'), repoRoot: wtDir, log: () => {} }, { platform, tag })
    // 真正的起手檢查（local_sign_publish 的第 0 步與第 1 步；--platform linux 時由它轉進 linux_publish）：git 全是真的，
    // 只有 gh、firebase、簽章金鑰、貼群組是假的。gh 查 run 一律回「沒有」，所以順利的結果是停在第 1 步「找不到成功 run」，
    // 也就是 HEAD 對標籤、標籤是 main 祖先、workflow 位元組相同這些 git 比對都過了。
    const startCheck = (argv) => {
      const ghCalls = []
      const deps = {
        git: (a) => gitOut(wtDir, a),
        gh: (a) => { ghCalls.push(a.join(' ')); return a[0] === 'auth' ? '' : JSON.stringify({ workflow_runs: [] }) },
        asnCli: async () => ({ status: 0, stdout: '', stderr: '' }),
        firebase: async () => 'ci@example.invalid',
        signer: { check: async () => ({ ok: true }) },
        fs, repoRoot: wtDir, log: () => {},
      }
      return localSignPublish(parseSignArgs(argv), deps).then((r) => ({ r, ghCalls }))
    }
    return { shaA, shaB, headOf, prep, startCheck, cleanup }
  } catch (e) {
    cleanup()
    throw e
  }
}

test('#2817 標籤打完後主線又進了一個提交：電腦版與 Linux 的起手檢查都不失敗（真的 git）', async () => {
  const fx = makeReleaseRepo()
  try {
    assert.notEqual(fx.shaA, fx.shaB, '前提：標籤之後主線真的又進了一個提交')
    const stoppedAtGithub = (r, who) => {
      assert.equal(r.failedStep, 1, `${who}的起手檢查（第 0 步）不該失敗：${r.error}`)
      assert.match(r.error, /找不到這個標籤的成功 run/, `${who}要順利走到需要 GitHub 的那一步：${r.error}`)
    }
    // 電腦版：先準備工作樹，再跑真正的起手檢查（要求 HEAD 等於標籤的提交）
    const pd = fx.prep('desktop', TAG_DESKTOP)
    assert.equal(pd.ok, true, `電腦版準備工作樹：${pd.cat}`)
    const d = await fx.startCheck(['--tag', TAG_DESKTOP, '--dry-run'])
    stoppedAtGithub(d.r, '電腦版')
    assert.ok(d.ghCalls.some((c) => c.startsWith('api ') && c.includes('asn-release.yml/runs')), '電腦版有走到查 run 那一步')
    // Linux：同一個工作樹接著準備，再跑 Linux 的起手檢查（要求 HEAD 等於最新 origin/main 且工作樹乾淨）
    const pl = fx.prep('linux', TAG_LINUX)
    assert.equal(pl.ok, true, `Linux 準備工作樹：${pl.cat}`)
    const l = await fx.startCheck(['--platform', 'linux', '--tag', TAG_LINUX, '--dry-run'])
    stoppedAtGithub(l.r, 'Linux')
    assert.ok(l.ghCalls.some((c) => c.startsWith('api ') && c.includes('asn-release-linux.yml/runs')), 'Linux 有走到查 run 那一步')
  } finally { fx.cleanup() }
})

test('#2817 電腦版切到的是標籤那個提交、Linux 切到的是最新 origin/main（各自斷言實際 HEAD）', () => {
  const fx = makeReleaseRepo()
  try {
    // 電腦版：HEAD 是標籤指到的提交（附註標籤也要剝成提交），不是比它新的主線
    const pd = fx.prep('desktop', TAG_DESKTOP)
    assert.equal(pd.ok, true, `電腦版準備工作樹：${pd.cat}`)
    assert.equal(fx.headOf(), fx.shaA, '電腦版 HEAD 要等於標籤的提交')
    assert.notEqual(fx.headOf(), fx.shaB, '電腦版不能被切到標籤之後才進的主線')
    // 找不到標籤：失敗、給固定文案，工作樹原地不動（不退而求其次切到主線）
    const miss = fx.prep('desktop', 'v9.9.8')
    assert.equal(miss.ok, false)
    assert.equal(miss.cat, '找不到標籤 v9.9.8，請確認標籤已推上並抓到本機')
    assert.equal(fx.headOf(), fx.shaA, '找不到標籤時不動工作樹')
    // Linux：HEAD 是最新的 origin/main（標籤之後才進的那個提交）
    const pl = fx.prep('linux', TAG_LINUX)
    assert.equal(pl.ok, true, `Linux 準備工作樹：${pl.cat}`)
    assert.equal(fx.headOf(), fx.shaB, 'Linux HEAD 要等於最新的 origin/main')
  } finally { fx.cleanup() }
})
