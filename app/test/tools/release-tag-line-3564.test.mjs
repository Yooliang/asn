import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { releaseTag, FILES, COMMIT_PATHS, PINS_PATH, WEZTERM_WORKFLOW, TAG_PREFIX } from '../../../release/release-tag.mjs'
import { nextVersion } from '../../../release/version_line.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const CUR = JSON.parse(fs.readFileSync(path.join(REPO, FILES.packageJson), 'utf8')).version
const NEXT = nextVersion(CUR)
const LINE = `release/${NEXT}`
const TAGS = [`v${NEXT}`, `linux-v${NEXT}`, `android-v${NEXT}`]
const RULES = [{ glob: 'app/ui/**', platforms: ['desktop', 'linux', 'android'] }]

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-tag-line-'))
  const dir = path.join(root, 'work')
  const bare = path.join(root, 'remote.git')
  const git = (cwd, args, input) => execFileSync('git', ['-c', 'core.quotepath=off', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] })
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  fs.mkdirSync(dir)
  for (const rel of [...COMMIT_PATHS, PINS_PATH, WEZTERM_WORKFLOW]) put(rel, fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n'))
  const pins = JSON.parse(fs.readFileSync(path.join(dir, PINS_PATH), 'utf8'))
  const rel = /^\s*RELEASE_TAG: '([^']+)'/m.exec(fs.readFileSync(path.join(dir, WEZTERM_WORKFLOW), 'utf8'))[1]
  put(PINS_PATH, JSON.stringify({ ...pins, linux_tag: rel, windows_bundle: { ...pins.windows_bundle, tag: rel } }, null, 2))
  put('app/ui/x.js', 'export const a = 1\n')
  git(root, ['init', '-q', '--bare', '-b', 'main', bare])
  git(dir, ['init', '-q', '-b', 'main'])
  git(dir, ['config', 'user.email', 'test@example.invalid'])
  git(dir, ['config', 'user.name', 'test'])
  git(dir, ['config', 'core.autocrlf', 'false'])
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'base'])
  for (const t of [`v${CUR}`, `linux-v${CUR}`, `android-v${CUR}`]) git(dir, ['tag', t])
  put('app/ui/x.js', 'export const a = 2\n')
  git(dir, ['commit', '-q', '-am', '改畫面'])
  git(dir, ['remote', 'add', 'origin', bare])
  git(dir, ['push', '-q', 'origin', 'main', '--tags'])
  git(dir, ['fetch', '-q', 'origin'])
  put('../items.json', JSON.stringify(['改善：測試條目。（#3564）']))

  const logs = []
  const calls = []
  const deps = {
    git: (args, o = {}) => { calls.push(args); return git(dir, args, o.input) },
    run: () => ({ ok: true, output: '' }),
    rules: RULES,
    readFile: (p) => fs.readFileSync(path.resolve(dir, p), 'utf8'),
    writeFile: (p, t) => fs.writeFileSync(path.resolve(dir, p), t),
    cwd: root,
    now: () => new Date('2026-12-15T00:00:00Z'),
    log: (s) => logs.push(s),
  }
  const remoteRefs = () => Object.fromEntries(git(bare, ['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n').map((l) => l.split(' ')))
  const release = (over = {}, releaseLine, extra = {}) => releaseTag({ version: NEXT, itemsFile: 'items.json', allowSkip: false, dryRun: false, ...over }, { ...deps, releaseLine, ...extra })
  return { root, dir, bare, git, deps, logs, calls, remoteRefs, release, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('#3564 開著：打標籤時把發布線建在標籤那個提交', async () => {
  const s = makeRepo()
  try {
    const r = await s.release()
    assert.equal(r.ok, true, s.logs.join('\n'))
    const refs = s.remoteRefs()
    assert.equal(refs[`refs/heads/${LINE}`], refs['refs/heads/main'])
    for (const t of TAGS) assert.equal(refs[`refs/tags/${t}`], refs[`refs/heads/${LINE}`], t)
  } finally { s.cleanup() }
})

test('#3564 發布線推不上去時，標籤一個都不會上遠端，接續指令是同一次原子推送', async () => {
  const s = makeRepo()
  try {
    const hook = path.join(s.bare, 'hooks', 'update')
    fs.writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/heads/release/*) exit 1 ;; esac\nexit 0\n', { mode: 0o755 })
    const r = await s.release()
    assert.equal(r.ok, false)
    assert.equal(r.failedStep, '推標籤')
    const refs = s.remoteRefs()
    assert.equal(refs[`refs/heads/${LINE}`], undefined)
    for (const t of TAGS) assert.equal(refs[`refs/tags/${t}`], undefined, t)
    const head = s.git(s.dir, ['rev-parse', 'HEAD']).trim()
    assert.ok(s.logs.join('\n').includes(`git push --atomic origin ${head}:refs/heads/${LINE} ${TAGS.join(' ')}`), s.logs.join('\n'))
  } finally { s.cleanup() }
})

test('#3564 發布線推得上去、某個標籤被拒時，發布線和其他標籤都不會留在遠端', async () => {
  const s = makeRepo()
  try {
    const hook = path.join(s.bare, 'hooks', 'update')
    fs.writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/tags/android-*) exit 1 ;; esac\nexit 0\n', { mode: 0o755 })
    const r = await s.release()
    assert.equal(r.ok, false)
    assert.equal(r.failedStep, '推標籤')
    const refs = s.remoteRefs()
    assert.equal(refs[`refs/heads/${LINE}`], undefined)
    for (const t of TAGS) assert.equal(refs[`refs/tags/${t}`], undefined, t)
  } finally { s.cleanup() }
})

test('#3564 開著：遠端已經有同名發布線就在改檔前停下', async () => {
  const s = makeRepo()
  try {
    s.git(s.dir, ['push', '-q', 'origin', `HEAD:refs/heads/${LINE}`])
    const before = s.remoteRefs()
    const r = await s.release()
    assert.equal(r.ok, false)
    assert.equal(r.failedStep, '前置檢查')
    assert.match(s.logs.join('\n'), /遠端已經有發布線/)
    assert.deepEqual(s.remoteRefs(), before)
  } finally { s.cleanup() }
})

test('#5097 沒有總開關：舊呼叫端還傳 releaseLine: false，也照樣把發布線和標籤一次推上去', async () => {
  const s = makeRepo()
  try {
    const r = await s.release({}, false)
    assert.equal(r.ok, true, s.logs.join('\n'))
    const refs = s.remoteRefs()
    assert.equal(refs[`refs/heads/${LINE}`], refs['refs/heads/main'])
    for (const t of TAGS) assert.equal(refs[`refs/tags/${t}`], refs[`refs/heads/${LINE}`], t)
    assert.deepEqual(s.calls.filter((a) => a[0] === 'push' && a[2] !== 'HEAD:main').map((a) => a[1]), ['--atomic'])
  } finally { s.cleanup() }
})

test('#3564 一次推的標籤不能超過三個：GitHub 超過三個就不觸發任何建置', () => {
  assert.ok(Object.keys(TAG_PREFIX).length <= 3)
})

test('#5097 推不上去又查不到遠端標籤時，接續只給一條發布線和標籤一起推的原子指令，不叫人逐一推標籤', async () => {
  const s = makeRepo()
  try {
    fs.writeFileSync(path.join(s.bare, 'hooks', 'update'), '#!/bin/sh\ncase "$1" in refs/heads/release/*) exit 1 ;; esac\nexit 0\n', { mode: 0o755 })
    const git = (args, o) => {
      if (args[0] === 'ls-remote' && args[1] === '--tags') throw new Error('連不上遠端')
      return s.deps.git(args, o)
    }
    const r = await s.release({}, undefined, { git })
    assert.equal(r.ok, false)
    assert.equal(r.failedStep, '推標籤')
    const out = s.logs.join('\n')
    const head = s.git(s.dir, ['rev-parse', 'HEAD']).trim()
    assert.ok(out.includes(`git push --atomic origin ${head}:refs/heads/${LINE} ${TAGS.join(' ')}`), out)
    assert.ok(!out.includes('逐一執行'), out)
  } finally { s.cleanup() }
})
