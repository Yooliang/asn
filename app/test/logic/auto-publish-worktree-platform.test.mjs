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
const TAG_SIDE = 'v9.9.7'   // 指到沒進 main 的分支提交
const TAG_NEWER = 'v9.9.10' // 指到 B（比工作樹目前的 HEAD 新）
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
    for (const rel of ['.github/workflows/asn-release.yml', '.github/workflows/asn-release-linux.yml', 'release/FIREBASE_TOOLS_VERSION', 'site_official/public/index.html', 'site_official/public/update/latest.json']) {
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
    // 新標籤：打在 B（比工作樹目前的 HEAD 更新，每次新發版都是這樣）
    gitOut(authorDir, ['tag', TAG_NEWER])
    gitOut(authorDir, ['push', 'origin', `refs/tags/${TAG_NEWER}`])
    // 沒進 main 的提交：從 A 另開一條分支多一個提交、打標籤、只把標籤推上去（分支本身不推），所以它不是 origin/main 的祖先
    gitOut(authorDir, ['checkout', '-q', '-b', 'side', shaA])
    fs.writeFileSync(path.join(authorDir, 'side.txt'), '沒進 main 的提交\n')
    gitOut(authorDir, ['add', 'side.txt'])
    gitOut(authorDir, ['commit', '-m', '提交 S：只在分支上、沒進 main'])
    const shaSide = gitOut(authorDir, ['rev-parse', 'HEAD']).trim()
    gitOut(authorDir, ['tag', TAG_SIDE])
    gitOut(authorDir, ['push', 'origin', `refs/tags/${TAG_SIDE}`])
    gitOut(authorDir, ['checkout', '-q', 'main'])
    const headOf = () => gitOut(wtDir, ['rev-parse', 'HEAD']).trim()
    const prep = (platform, tag, over, releaseLine) => prepareWorktree({ git: (a) => over?.(a) ?? gitRun(wtDir, a), readFile: (p) => fs.readFileSync(p, 'utf8'), repoRoot: wtDir, log: () => {}, releaseLine }, { platform, tag })
    const startCheck = (argv, releaseLine) => {
      const ghCalls = []
      const deps = {
        releaseLine,
        git: (a) => gitOut(wtDir, a),
        gh: (a) => { ghCalls.push(a.join(' ')); return a[0] === 'auth' ? '' : JSON.stringify({ workflow_runs: [] }) },
        asnCli: async () => ({ status: 0, stdout: '', stderr: '' }),
        firebase: async () => 'ci@example.invalid',
        signer: { check: async () => ({ ok: true }) },
        fs, repoRoot: wtDir, log: () => {},
      }
      return localSignPublish(parseSignArgs(argv), deps).then((r) => ({ r, ghCalls }))
    }
    const cutLine = (version) => gitOut(authorDir, ['push', 'origin', `${shaA}:refs/heads/release/${version}`])
    const commitOnLine = (version) => {
      gitOut(authorDir, ['checkout', '-q', '--detach', shaA])
      fs.writeFileSync(path.join(authorDir, 'fix.txt'), '只在發布線的提交\n')
      gitOut(authorDir, ['add', 'fix.txt'])
      gitOut(authorDir, ['commit', '-m', '提交 F：只在發布線'])
      const sha = gitOut(authorDir, ['rev-parse', 'HEAD']).trim()
      gitOut(authorDir, ['tag', `v${version}`])
      gitOut(authorDir, ['tag', `linux-v${version}`])
      gitOut(authorDir, ['push', 'origin', `HEAD:refs/heads/release/${version}`, `refs/tags/v${version}`, `refs/tags/linux-v${version}`])
      gitOut(authorDir, ['checkout', '-q', 'main'])
      return sha
    }
    const changeWorkflowsOnMain = () => {
      for (const rel of ['.github/workflows/asn-release.yml', '.github/workflows/asn-release-linux.yml']) fs.appendFileSync(path.join(authorDir, ...rel.split('/')), '\n')
      gitOut(authorDir, ['commit', '-am', '主線改了發版流程檔'])
      gitOut(authorDir, ['push', 'origin', 'main'])
      return gitOut(authorDir, ['rev-parse', 'HEAD']).trim()
    }
    return { shaA, shaB, shaSide, headOf, prep, startCheck, cutLine, commitOnLine, changeWorkflowsOnMain, cleanup }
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
    // 新標籤比工作樹目前的 HEAD 更新（每次新發版都是這樣）：祖先要對 origin/main 看，不是對目前的 HEAD，所以照常成功、HEAD 到標籤的提交
    const newer = fx.prep('desktop', TAG_NEWER)
    assert.equal(newer.ok, true, `新標籤要成功：${newer.cat}`)
    assert.equal(fx.headOf(), fx.shaB, '電腦版 HEAD 要到新標籤的提交')
    // Linux：HEAD 是最新的 origin/main（標籤之後才進的那個提交）
    const pl = fx.prep('linux', TAG_LINUX)
    assert.equal(pl.ok, true, `Linux 準備工作樹：${pl.cat}`)
    assert.equal(fx.headOf(), fx.shaB, 'Linux HEAD 要等於最新的 origin/main')
  } finally { fx.cleanup() }
})

test('#2817 電腦版切標籤前先確認該提交在 origin/main 上：標籤指到沒進 main 的提交就失敗，工作樹原地不動', () => {
  const fx = makeReleaseRepo()
  try {
    assert.notEqual(fx.shaSide, fx.shaA)
    // 從工作樹一開始的位置（標籤那個提交）出發
    const first = fx.prep('desktop', TAG_SIDE)
    assert.equal(first.ok, false, '標籤的提交不在 main 上，不能準備成功')
    assert.equal(first.cat, `標籤 ${TAG_SIDE} 的提交不在 main 上，不自動發佈`)
    assert.equal(fx.headOf(), fx.shaA, '失敗時工作樹原地不動，不能被切到那個提交')
    // 從最新 main 出發（Linux 剛跑完）：一樣失敗、一樣不動
    assert.equal(fx.prep('linux', TAG_LINUX).ok, true)
    assert.equal(fx.headOf(), fx.shaB)
    const second = fx.prep('desktop', TAG_SIDE)
    assert.equal(second.ok, false)
    assert.equal(fx.headOf(), fx.shaB, '從最新 main 出發時也原地不動')
    // git 自己出錯（結束碼 128，不是「不是祖先」的 1）也一律失敗、不放行：真 git 造不出這種情形，這一案用假的回答
    const broken = fx.prep('desktop', TAG_DESKTOP, (a) => a[0] === 'merge-base' ? { status: 128, stdout: '', stderr: 'fatal: Not a valid object name origin/main' } : null)
    assert.equal(broken.ok, false, 'git 出錯不能放行')
    assert.equal(broken.cat, `標籤 ${TAG_DESKTOP} 的提交不在 main 上，不自動發佈`)
    assert.equal(fx.headOf(), fx.shaB, 'git 出錯時工作樹原地不動')
    // 對照：同一個倉庫裡，標籤在 main 上的電腦版照常準備成功
    assert.equal(fx.prep('desktop', TAG_DESKTOP).ok, true)
    assert.equal(fx.headOf(), fx.shaA)
  } finally { fx.cleanup() }
})

test('#2817 Linux 剛跑完（HEAD 在最新 main）時，電腦版要切回標籤那個提交；不認得的平台與沒給標籤的電腦版直接失敗、不動工作樹', () => {
  const fx = makeReleaseRepo()
  try {
    assert.equal(fx.prep('linux', TAG_LINUX).ok, true)
    assert.equal(fx.headOf(), fx.shaB, '前提：Linux 跑完 HEAD 在最新 main')
    assert.equal(fx.prep('desktop', TAG_DESKTOP).ok, true)
    assert.equal(fx.headOf(), fx.shaA, '電腦版要從最新 main 切回標籤的提交（最常見的方向）')
    assert.equal(fx.prep('linux', TAG_LINUX).ok, true)
    assert.equal(fx.prep('android', 'android-v9.9.9').ok, false, '不認得的平台不猜')
    assert.equal(fx.prep('desktop', undefined).ok, false, '電腦版沒給標籤不猜')
    assert.equal(fx.headOf(), fx.shaB, '兩種失敗都沒動工作樹')
  } finally { fx.cleanup() }
})

async function prepThenCheck(fx, platform, tag, releaseLine) {
  const p = fx.prep(platform, tag, null, releaseLine)
  assert.equal(p.ok, true, `${platform}：${p.cat}`)
  const argv = platform === 'linux' ? ['--platform', 'linux', '--tag', tag, '--dry-run'] : ['--tag', tag, '--dry-run']
  return (await fx.startCheck(argv, releaseLine)).r
}

test('#3564 標籤提交只在發布線、不在主線：開關開著兩個平台都過，關著就被拒', async () => {
  const fx = makeReleaseRepo()
  try {
    const sha = fx.commitOnLine('9.9.8')
    for (const [platform, tag] of [['desktop', 'v9.9.8'], ['linux', 'linux-v9.9.8']]) {
      const on = await prepThenCheck(fx, platform, tag, true)
      assert.equal(fx.headOf(), sha, `${platform}停在發布線的提交`)
      assert.match(on.error, /找不到這個標籤的成功 run/, `${platform}：${on.error}`)
    }
    const desk = fx.prep('desktop', 'v9.9.8', null, false)
    assert.equal(desk.ok, false)
    assert.match(desk.cat, /提交不在 main 上/)
    const linux = await prepThenCheck(fx, 'linux', 'linux-v9.9.8', false)
    assert.match(linux.error, /不是 origin\/main 的祖先/)
  } finally { fx.cleanup() }
})

test('#3564 發布線開著：主線改了發版流程檔，兩個平台照樣停在發布線並過起手檢查；關著就停在流程檔不同', async () => {
  const fx = makeReleaseRepo()
  try {
    fx.cutLine('9.9.9')
    const mainSha = fx.changeWorkflowsOnMain()
    const check = (platform, tag, releaseLine) => prepThenCheck(fx, platform, tag, releaseLine)
    for (const [platform, tag] of [['desktop', TAG_DESKTOP], ['linux', TAG_LINUX]]) {
      const on = await check(platform, tag, true)
      assert.equal(fx.headOf(), fx.shaA, `${platform}停在發布線`)
      assert.match(on.error, /找不到這個標籤的成功 run/, `${platform}：${on.error}`)
    }
    for (const [platform, tag, head] of [['desktop', TAG_DESKTOP, fx.shaA], ['linux', TAG_LINUX, mainSha]]) {
      const off = await check(platform, tag, false)
      assert.equal(fx.headOf(), head)
      assert.match(off.error, /與 origin\/main 上的不同/, `${platform}：${off.error}`)
    }
  } finally { fx.cleanup() }
})
