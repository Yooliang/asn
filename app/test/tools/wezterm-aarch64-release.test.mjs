// #2863 2b：ARM 的 WezTerm 包追加到既有 release 只能「只加不換」。用真的修補、腳本、workflow 與 asn.4 的資產清單，配假的 gh 與暫存 git repo，不碰網路。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { check, upload, sourceDiff, uploadNames, PRODUCT_SCRIPTS, SUMS_NAME, SOURCE_NAME } from '../../../build/wezterm/wezterm-aarch64-release.mjs'
import { buildZip } from '../../../release/zip_lite.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const rd = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const WF = rd('.github/workflows/wezterm-build.yml')
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex')
const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p))

const UP = '20240203-110809-5046fc22'
const TAG = `wezterm-${UP}-asn.4`
const baseEnv = {
  UPSTREAM_TAG: UP, ASN_SUFFIX: 'asn.4', RELEASE_TAG: TAG, UPSTREAM_SHA: '5046fc225992db6ba2ef8812743fadfdfe4b184a',
  PATCH_SHA: '29d01fc8e53f4d0fe0c1cf4f31b64b49358a2ff8', RUST_VERSION: '1.76.0', RUN_URL: 'https://example.invalid/run/1', REPO: 'Yooliang/asn',
}
const ARM_TARS = ['Debian12', 'Ubuntu22.04'].map(l => `wezterm-${UP}-asn.4.${l}.aarch64.tar.xz`)
// asn.4 現有的九個資產（公開 API 取得）
const REAL_ASSETS = [
  ['LICENSE.md', 1529, '37db33bbbd7348969eda397b89a16f252d56c1ca7481b6ccaf56ccdcbab5dcca'],
  ['SHA256SUMS', 728, 'e7b09efcbe306dfe1b1441d2339a18b81dcbc282e4db649e3fa615dc502fcb02'],
  ['SOURCE.txt', 700, '1cc88a357b3bfe966dcfb6ef56b02dbda8212bb7a50cc378f9e5f75a7431a60f'],
  [`wezterm-${UP}-asn.4.Debian10.tar.xz`, 15715460, '3568854077374ac5ebe9228b40e19599d5c1a47ef0692bf1dbc751298df29ea8'],
  [`wezterm-${UP}-asn.4.Debian11.tar.xz`, 15747708, '45c55778f8363e7dc4c88d4389c18362beea9acb1d808e0df8f13e7cfab5b602'],
  [`wezterm-${UP}-asn.4.Debian12.tar.xz`, 15829624, '46949a6bf1ef0d748bd41cf64e9e482958610232e72dd83a6c3013a33653a99e'],
  [`wezterm-${UP}-asn.4.Ubuntu20.04.tar.xz`, 15777640, 'b45486476110c4c4754dcb3548a12485d4fa28cffc7d60c7bad9fcd05f323206'],
  [`wezterm-${UP}-asn.4.Ubuntu22.04.tar.xz`, 15821164, 'c057cdeed782e2f0cb18e94d0a8a28293441f74ad0dab8e2cd976da3e4926aa1'],
  [`WezTerm-windows-${UP}-asn.4.zip`, 46671337, '84cfb7b5d2dbbfcf122f296eae9eb84526cb3ad3346d4af8e7a29696c4ae9243'],
].map(([name, size, d]) => ({ name, size, digest: `sha256:${d}` }))

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}
const put = (repo, file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text) }
// release 當時的 workflow：還沒有 ARM 列、矩陣沒有 runner／family／suffix
const oldWorkflow = WF.split('\n').filter(l => !l.includes("family: 'aarch64'")).join('\n').replace(/, runner: '[^']*', family: '[^']*', suffix: ''/g, '')

/** 兩個 commit 的暫存 repo：第一個是 release 當時（腳本在舊位置），第二個是現在（腳本搬到 build/wezterm/）。change 在第二個 commit 之前動手腳 */
function makeRepo(change = () => {}) {
  const repo = tmp('wz-arm-repo-')
  git(repo, 'init', '-q', '.')
  const patches = fs.readdirSync(path.join(ROOT, 'patches/wezterm'))
  for (const f of patches) put(repo, `patches/wezterm/${f}`, rd(`patches/wezterm/${f}`))
  for (const f of [...PRODUCT_SCRIPTS, 'wezterm-release-prepare.sh']) put(repo, `.github/scripts/${f}`, rd(`build/wezterm/${f}`))
  put(repo, '.github/workflows/wezterm-build.yml', oldWorkflow)
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'release')
  const released = git(repo, 'rev-parse', 'HEAD')
  fs.mkdirSync(path.join(repo, 'build/wezterm'), { recursive: true })
  for (const f of fs.readdirSync(path.join(repo, '.github/scripts'))) fs.renameSync(path.join(repo, '.github/scripts', f), path.join(repo, 'build/wezterm', f))
  put(repo, '.github/workflows/wezterm-build.yml', WF)
  put(repo, 'build/wezterm-pins.json', JSON.stringify({ linux_tag: TAG }))
  change(repo)
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'now')
  return { repo, released, head: git(repo, 'rev-parse', 'HEAD') }
}
const makeDist = (names = ARM_TARS) => { const d = tmp('wz-arm-dist-'); for (const n of names) fs.writeFileSync(path.join(d, n), `包 ${n}`); return d }

/** 假的 gh：只認得讀 release、讀 tag、上傳；其他呼叫記下來並丟錯 */
function fakeGh(released, { assets = REAL_ASSETS, failAt = 0, afterUpload } = {}) {
  const state = { assets: structuredClone(assets), calls: [], uploads: [] }
  const gh = args => {
    state.calls.push(args)
    if (args[0] === 'api' && args.length === 2 && args[1] === `repos/Yooliang/asn/releases/tags/${TAG}`) return JSON.stringify({ tag_name: TAG, target_commitish: released, immutable: false, assets: state.assets })
    if (args[0] === 'api' && args.length === 2 && args[1] === `repos/Yooliang/asn/git/ref/tags/${TAG}`) return JSON.stringify({ object: { sha: released, type: 'commit' } })
    if (args[0] === 'release' && args[1] === 'upload') {
      const file = args[3]
      state.uploads.push(path.basename(file))
      if (state.uploads.length === failAt) throw new Error('上傳中斷（假的）')
      const buf = fs.readFileSync(file)
      state.assets.push({ name: path.basename(file), size: buf.length, digest: `sha256:${sha(buf)}` })
      afterUpload?.(state)
      return ''
    }
    throw new Error(`不該有的 gh 呼叫：${args.join(' ')}`)
  }
  return { gh, state }
}

function setup(opts = {}) {
  const r = makeRepo(opts.change)
  const dist = makeDist()
  const fake = fakeGh(r.released, opts)
  const logs = []
  const summaryFile = path.join(tmp('wz-arm-sum-'), 'summary.md')
  const env = { ...baseEnv, COMMIT_SHA: r.head, GITHUB_STEP_SUMMARY: summaryFile }
  const deps = { gh: fake.gh, repo: r.repo, snapshot: path.join(path.dirname(summaryFile), 'before.json'), log: m => logs.push(m) }
  return { ...r, dist, env, deps, logs, state: fake.state, summary: () => fs.readFileSync(summaryFile, 'utf8') }
}
const runAll = s => { check(s.dist, s.env, s.deps); upload(s.dist, s.env, s.deps) }
const onlyAllowedCalls = state => { for (const a of state.calls) assert.ok((a[0] === 'api' && a.length === 2) || (a[0] === 'release' && a[1] === 'upload' && a.length === 6), `只准讀取與上傳：gh ${a.join(' ')}`) }

test('#2863 正常路徑：腳本只搬位置、內容不變 → 通過；先兩個包再兩個文字檔，只多四個，舊資產原樣', () => {
  const s = setup()
  runAll(s)
  assert.deepEqual(s.state.uploads, [...ARM_TARS, SUMS_NAME, SOURCE_NAME])
  assert.deepEqual(s.state.assets.slice(0, 9), REAL_ASSETS)
  assert.equal(s.state.assets.length, 13)
  onlyAllowedCalls(s.state)
  const sums = fs.readFileSync(path.join(s.dist, SUMS_NAME), 'utf8')
  assert.equal(sums, ARM_TARS.map(n => `${sha(Buffer.from(`包 ${n}`))}  ${n}\n`).join(''))
  assert.match(s.summary(), /追加前的資產[\s\S]*追加後的資產/)
})

test('#2863 同名資產已存在 → 失敗且一次都沒上傳（四個名稱各試一次）', () => {
  for (const name of uploadNames(baseEnv)) {
    const s = setup({ assets: [...REAL_ASSETS, { name, size: 1, digest: 'sha256:00' }] })
    assert.throws(() => runAll(s), /同名資產/)
    assert.equal(s.state.uploads.length, 0, name)
  }
})

const rejected = (change, re) => {
  const s = setup({ change })
  assert.throws(() => runAll(s), re)
  assert.equal(s.state.uploads.length, 0)
}
const touch = file => repo => { const p = path.join(repo, file); const t = fs.readFileSync(p, 'utf8'); fs.writeFileSync(p, `X${t.slice(1)}`) }

test('#2863 原始碼內容改一個字 → 紅：修補檔、清單、每一支影響產物的腳本', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'patches/wezterm'))) rejected(touch(`patches/wezterm/${f}`), /內容不同/)
  for (const f of PRODUCT_SCRIPTS) rejected(touch(`build/wezterm/${f}`), /內容不同/)
})

test('#2863 發佈前檢查腳本不影響二進位，改它不擋追加', () => {
  const s = setup({ change: touch('build/wezterm/wezterm-release-prepare.sh') })
  runAll(s)
  assert.equal(s.state.uploads.length, 4)
})

test('#2863 少一個、多一個修補檔、少一支腳本、整個清單找不到 → 失敗', () => {
  rejected(r => fs.rmSync(path.join(r, 'patches/wezterm/0002-procinfo-parent-start-time.patch')), /少了檔案/)
  rejected(r => put(r, 'patches/wezterm/0004-more.patch', 'x\n'), /多了檔案/)
  rejected(r => fs.rmSync(path.join(r, 'build/wezterm/wezterm-build-linux.sh')), /找不到/)
  rejected(r => fs.rmSync(path.join(r, 'patches'), { recursive: true }), /找不到任何修補檔/)
})

test('#2863 workflow 影響產物的設定或 ARM 映像和 release 當時不同 → 失敗', () => {
  const edit = (re, to) => r => { assert.match(WF, re); put(r, '.github/workflows/wezterm-build.yml', WF.replace(re, to)) }
  for (const k of ['UPSTREAM_SHA', 'PATCH_SHA', 'RUST_VERSION']) rejected(edit(new RegExp(`^  ${k}: '[^']*'`, 'm'), `  ${k}: '0'`), new RegExp(`${k} 不同`))
  for (const label of ['Debian12', 'Ubuntu22.04']) rejected(edit(new RegExp(`@sha256:[0-9a-f]{64}(?=', label: '${label}'[^\\n]*aarch64)`), `@sha256:${'0'.repeat(64)}`), /映像不同/)
})

test('#2863 固定版本檔的 linux_tag 不同、tag 指到別的 commit → 失敗', () => {
  rejected(r => put(r, 'build/wezterm-pins.json', JSON.stringify({ linux_tag: `wezterm-${UP}-asn.3` })), /linux_tag/)
  const s = setup()
  const gh = args => (args[1]?.includes('/git/ref/') ? JSON.stringify({ object: { sha: 'f'.repeat(40) } }) : s.deps.gh(args))
  assert.throws(() => check(s.dist, s.env, { ...s.deps, gh }), /指到/)
})

test('#2863 追加後舊資產的雜湊或大小變了、舊資產不見、多出第五個 → 失敗', () => {
  const cases = [
    [st => { st.assets[3] = { ...st.assets[3], digest: `sha256:${'0'.repeat(64)}` } }, /舊資產變了/],
    [st => { st.assets[3] = { ...st.assets[3], size: 1 } }, /舊資產變了/],
    [st => { if (st.assets[0].name === 'LICENSE.md') st.assets.shift() }, /舊資產不見了/],
    [st => { if (st.uploads.length === 4) st.assets.push({ name: 'extra', size: 1, digest: 'sha256:00' }) }, /不是剛好這四個/],
  ]
  for (const [afterUpload, re] of cases) {
    const s = setup({ afterUpload })
    assert.throws(() => runAll(s), re)
    onlyAllowedCalls(s.state)
  }
})

test('#2863 第 N 個上傳失敗 → 丟錯、不再往下、沒有任何其他寫入呼叫、訊息列出已上傳的', () => {
  const all = [...ARM_TARS, SUMS_NAME, SOURCE_NAME]
  for (let n = 1; n <= 4; n++) {
    const s = setup({ failAt: n })
    assert.throws(() => runAll(s), /上傳中斷/)
    assert.deepEqual(s.state.uploads, all.slice(0, n))
    onlyAllowedCalls(s.state)
    const msg = s.logs.join('\n')
    assert.match(msg, /請回報領隊/)
    assert.ok(msg.includes(`目前已上傳：${all.slice(0, n - 1).join('、') || '（沒有任何一個）'}。`), msg)
    assert.match(s.summary(), /追加失敗/)
  }
})

// ---- 建置步驟本身的零差異（夾具是現行 workflow 的原文，只在指定位置動手腳） ----
const JOB_AT = WF.indexOf('\n  build-linux:\n')
const JOB_END = WF.indexOf('\n  build-windows:\n')
const JOB = WF.slice(JOB_AT, JOB_END)
/** 只改 build-linux 這一段；找不到要改的字就讓測試失敗，免得什麼都沒改卻通過 */
const inJob = (from, to) => repo => {
  assert.ok(JOB.includes(from), from)
  put(repo, '.github/workflows/wezterm-build.yml', WF.slice(0, JOB_AT) + JOB.replace(from, () => to) + WF.slice(JOB_END))
}
const inTop = (from, to) => repo => {
  assert.ok(WF.slice(0, JOB_AT).includes(from), from)
  put(repo, '.github/workflows/wezterm-build.yml', WF.replace(from, () => to))
}
const passes = change => { const s = setup({ change }); runAll(s); assert.equal(s.state.uploads.length, 4) }
const UPLOAD = '      - name: 上傳產物\n'
const LOG_UPLOAD = '      - name: 上傳實測 log\n'

test('#2863 建置步驟改任何一字 → 紅：docker run 多一個 -e、掛載、action 版本、step 的 env', () => {
  const re = /建置步驟不同/
  rejected(inJob('-e DEBIAN_ARCHIVE=', '-e EXTRA=1 \\\n            -e DEBIAN_ARCHIVE='), re)
  rejected(inJob('/scripts:ro', '/scripts'), re)
  rejected(inJob('dtolnay/rust-toolchain@b725', 'dtolnay/rust-toolchain@c725'), re)
  rejected(inJob('actions/checkout@11d5', 'actions/checkout@21d5'), re)
  rejected(inJob('          TARBALL: ', '          EXTRA: 1\n          TARBALL: '), re)
})

test('#2863 上傳之前多一步、少一步 → 紅', () => {
  rejected(inJob(UPLOAD, `      - run: strip "$RUNNER_TEMP"/wez-out/*\n${UPLOAD}`), /建置步驟不同/)
  rejected(inJob('      - name: 取上游原始碼、核對、套 #7706 與 ASN 修補\n        run: bash build/wezterm/wezterm-src-prepare.sh "$RUNNER_TEMP/wez-src"\n', ''), /建置步驟不同/)
})

test('#2863 上傳產物之後只准是上傳步驟 → 插 run 或別的 action 就紅；release 當時就有也紅', () => {
  rejected(inJob(LOG_UPLOAD, `      - run: echo x\n${LOG_UPLOAD}`), /這次建置 .*上傳產物之後還有別的步驟/)
  rejected(inJob(LOG_UPLOAD, `      - uses: actions/cache@0000000000000000000000000000000000000000\n${LOG_UPLOAD}`), /上傳產物之後還有別的步驟/)
  const s = setup()
  const now = fs.readFileSync(path.join(s.repo, '.github/workflows/wezterm-build.yml'), 'utf8')
  put(s.repo, '.github/workflows/wezterm-build.yml', now.replace(LOG_UPLOAD, `      - run: echo x\n${LOG_UPLOAD}`))
  git(s.repo, 'commit', '-q', '-am', 'bad release')
  const bad = git(s.repo, 'rev-parse', 'HEAD')
  assert.throws(() => sourceDiff(s.repo, bad, s.head), /release 當時 .*上傳產物之後還有別的步驟/)
})

test('#2863 擷取不到建置步驟 → 紅：沒有上傳步驟、上傳排在最前面、build-linux 改名', () => {
  rejected(r => put(r, '.github/workflows/wezterm-build.yml', WF.slice(0, JOB_AT) + JOB.replaceAll('actions/upload-artifact@', 'actions/other@') + WF.slice(JOB_END)), /找不到上傳步驟/)
  rejected(inJob('    steps:\n', '    steps:\n      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02\n'), /沒有任何建置步驟|之後還有別的步驟/)
  rejected(inJob('  build-linux:', '  build-linux2:'), /找不到 build-linux/)
})

test('#2863 build-linux 的 job 層加 env、container、defaults、services → 各紅', () => {
  for (const [key, body] of [['env', '      A: 1'], ['container', '      image: debian:12'], ['defaults', '      run:\n        shell: sh'], ['services', '      db:\n        image: x']]) {
    rejected(inJob('    steps:\n', `    ${key}:\n${body}\n    steps:\n`), new RegExp(`不允許的設定：${key}`))
  }
})

test('#2863 頂層 env 任何鍵新增、刪除、改值，或出現頂層 defaults → 紅', () => {
  rejected(inTop("OFFICIAL_ZIP_SIZE: '66162319'", "OFFICIAL_ZIP_SIZE: '1'"), /OFFICIAL_ZIP_SIZE 不同/)
  rejected(inTop('env:\n', "env:\n  CARGO_PROFILE_RELEASE_LTO: 'true'\n"), /CARGO_PROFILE_RELEASE_LTO 不同/)
  rejected(inTop("  OFFICIAL_ZIP_SIZE: '66162319'\n", ''), /OFFICIAL_ZIP_SIZE 不同/)
  rejected(inTop('env:\n', 'defaults:\n  run:\n    shell: sh\nenv:\n'), /頂層 defaults/)
})

test('#2863 只加整行註解與空行 → 通過；插在行尾反斜線之後會切斷指令 → 紅', () => {
  passes(inJob(UPLOAD, `\n      # 說明\n\n${UPLOAD}`))
  passes(inJob('          docker pull -q', '          # 說明\n\n          docker pull -q'))
  rejected(inJob('            -e DEBIAN_ARCHIVE=', '            # 說明\n            -e DEBIAN_ARCHIVE='), /建置步驟不同/)
  rejected(inJob('            -e DEBIAN_ARCHIVE=', '\n            -e DEBIAN_ARCHIVE='), /建置步驟不同/)
})

test('#2863 只差 matrix.suffix → 通過', () => {
  const s = setup()
  const file = '.github/workflows/wezterm-build.yml'
  assert.ok(JOB.includes('${{ matrix.suffix }}.tar.xz'))
  put(s.repo, file, WF.replaceAll('${{ matrix.suffix }}.tar.xz', '.tar.xz'))
  git(s.repo, 'commit', '-q', '-am', 'no suffix')
  const plain = git(s.repo, 'rev-parse', 'HEAD')
  assert.ok(sourceDiff(s.repo, plain, s.head).length)
})

// ---- 經由真的指令列與發佈前檢查腳本 ----
const BASH = process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe'].find(p => fs.existsSync(p)) : '/bin/bash'
const hasUnzip = BASH && spawnSync(BASH, ['-c', 'command -v unzip && command -v sha256sum && command -v node']).status === 0
const POSIX_ONLY = process.platform === 'win32' ? '假的 gh 是有執行權限的腳本，Windows 上跑不了（發佈 job 只在 Linux 跑）' : false

test('#2863 指令列 check → upload 接得起來（PATH 上放假的 gh）', { skip: POSIX_ONLY }, () => {
  const s = setup()
  const bin = tmp('wz-arm-bin-'), db = path.join(bin, 'db.json')
  fs.writeFileSync(db, JSON.stringify({ assets: REAL_ASSETS, calls: [] }))
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const a = process.argv.slice(2), db = JSON.parse(fs.readFileSync(${JSON.stringify(db)}))
db.calls.push(a.slice(0, 2))
if (a[1].includes('/git/ref/')) console.log(JSON.stringify({ object: { sha: '${s.released}' } }))
else if (a[0] === 'api') console.log(JSON.stringify({ tag_name: '${TAG}', target_commitish: '${s.released}', immutable: false, assets: db.assets }))
else { const b = fs.readFileSync(a[3]); db.assets.push({ name: path.basename(a[3]), size: b.length, digest: 'sha256:' + crypto.createHash('sha256').update(b).digest('hex') }) }
fs.writeFileSync(${JSON.stringify(db)}, JSON.stringify(db))
`, { mode: 0o755 })
  const env = { ...process.env, ...s.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, RUNNER_TEMP: bin, GITHUB_WORKSPACE: s.repo }
  const script = path.join(ROOT, 'build/wezterm/wezterm-aarch64-release.mjs')
  for (const cmd of ['check', 'upload']) {
    const r = spawnSync(process.execPath, [script, cmd, s.dist], { env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  assert.equal(JSON.parse(fs.readFileSync(db)).assets.length, 13)
  const again = spawnSync(process.execPath, [script, 'upload', s.dist], { env, encoding: 'utf8' })
  assert.notEqual(again.status, 0, '重跑要因同名而失敗')
  assert.match(again.stderr, /::error::.*同名資產/)
})

function runPrepare({ x64Extra = [], arm = ARM_TARS, binDir } = {}) {
  const dist = tmp('wz-x64-'), armDist = makeDist(arm)
  const x64 = ['Debian10', 'Debian11', 'Debian12', 'Ubuntu20.04', 'Ubuntu22.04'].map(l => `wezterm-${UP}-asn.4.${l}.tar.xz`)
  for (const n of [...x64, ...x64Extra]) fs.writeFileSync(path.join(dist, n), n)
  const license = Buffer.from('MIT\n')
  fs.writeFileSync(path.join(dist, `WezTerm-windows-${UP}-asn.4.zip`), buildZip([{ name: 'LICENSE.md', data: license }]))
  const env = { ...process.env, ...baseEnv, COMMIT_SHA: 'c'.repeat(40), LICENSE_SHA256: sha(license), GITHUB_STEP_SUMMARY: path.join(armDist, '..', `${path.basename(armDist)}.md`) }
  if (binDir) env.PATH = `${binDir}${path.delimiter}${env.PATH}`
  const r = spawnSync(BASH, [path.join(ROOT, 'build/wezterm/wezterm-release-prepare.sh').replaceAll('\\', '/'), dist.replaceAll('\\', '/'), armDist.replaceAll('\\', '/')], { env, encoding: 'utf8' })
  return { r, dist, armDist, x64 }
}

test('#2863 發佈前檢查：x64 五個＋ARM 兩個通過；SHA256SUMS 只有 x64 與 Windows，ARM 另放兩個檔', { skip: hasUnzip ? false : '找不到 bash 或 unzip（Windows 需要 Git Bash）' }, () => {
  const { r, dist, armDist, x64 } = runPrepare()
  assert.equal(r.status, 0, r.stderr + r.stdout)
  const sums = fs.readFileSync(path.join(dist, 'SHA256SUMS'), 'utf8')
  assert.ok(!sums.includes('aarch64'))
  assert.deepEqual(sums.trim().split('\n').map(l => /^[0-9a-f]{64} [ *](\S+)$/.exec(l)?.[1]), [...x64, `WezTerm-windows-${UP}-asn.4.zip`])
  assert.deepEqual(fs.readdirSync(armDist).sort(), [SUMS_NAME, SOURCE_NAME, ...ARM_TARS].sort())
})

test('#2863 發佈前檢查：Windows 的 sha256sum 在檔名前印「*」，清單裡也不能留「./」', { skip: POSIX_ONLY }, () => {
  const binDir = tmp('wz-star-')
  const real = spawnSync(BASH, ['-c', 'command -v sha256sum'], { encoding: 'utf8' }).stdout.trim()
  fs.writeFileSync(path.join(binDir, 'sha256sum'), `#!/bin/sh\nexec ${real} --binary "$@"\n`, { mode: 0o755 })
  const { r, dist, x64 } = runPrepare({ binDir })
  assert.equal(r.status, 0, r.stderr + r.stdout)
  const lines = fs.readFileSync(path.join(dist, 'SHA256SUMS'), 'utf8').trim().split('\n')
  assert.deepEqual(lines.map(l => /^[0-9a-f]{64} \*(\S+)$/.exec(l)?.[1]), [...x64, `WezTerm-windows-${UP}-asn.4.zip`])
})

test('#2863 發佈前檢查：ARM 少一個、ARM 混進 x64 的資料夾、x64 混進 ARM 的資料夾 → 失敗', { skip: hasUnzip ? false : '找不到 bash 或 unzip（Windows 需要 Git Bash）' }, () => {
  assert.notEqual(runPrepare({ arm: ARM_TARS.slice(1) }).r.status, 0)
  assert.notEqual(runPrepare({ x64Extra: [ARM_TARS[0]] }).r.status, 0)
  assert.notEqual(runPrepare({ arm: [...ARM_TARS, `wezterm-${UP}-asn.4.Debian11.tar.xz`] }).r.status, 0)
})
