import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { localSignPublish, parseArgs, WORKFLOW } from '../../../release/local_sign_publish.mjs'
import { LINUX_WORKFLOW } from '../../../release/linux_publish.mjs'
import { prepareWorktree } from '../../../release/auto_publish.mjs'
import { publishRelease } from '../../../release/github_release.mjs'
import { sameVersionRerunHint } from '../../../release/same_version_hint.mjs'
import { buildZip } from '../../../release/zip_lite.mjs'
import { appImageName, linuxUrl, mergeLinuxLatest, patchLinuxLinks } from '../../../release/linux_latest_lib.mjs'

const V = '0.2.38'
const OLD = '0.2.37'
const LATEST = 'site_official/public/update/latest.json'
const INDEX = 'site_official/public/index.html'
const EXE = `ASN_${V}_x64-setup.exe`
const APP = `ASN_${V}_amd64.AppImage`
const DEB = `ASN_${V}_amd64.deb`
const BRIDGES = ['asn-bridge', 'asn-cli'].flatMap(n => [`${n}_${V}_linux_x86_64`, `${n}_${V}_linux_aarch64`])
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex')
const b64 = b => Buffer.from(b).toString('base64')
const MARK = 'release/marker.txt'
const GONE = 'site_official/public/gone.txt'
const SKILL_JSON = 'site_official/public/skill/version.json'
const SKILL_DOC = 'site_official/public/skill/asn-cloud-agent.md'

const kp = crypto.generateKeyPairSync('ed25519')
const keyId = crypto.randomBytes(8)
const pubRaw = Buffer.concat([Buffer.from('Ed'), keyId, kp.publicKey.export({ type: 'spki', format: 'der' }).subarray(12)])
const PUBKEY = b64(`untrusted comment: minisign public key: TEST\n${b64(pubRaw)}\n`)
function minisign(bytes, fileName, stamp) {
  const sig = crypto.sign(null, crypto.createHash('blake2b512').update(bytes).digest(), kp.privateKey)
  const trusted = `timestamp:${stamp}\tfile:${fileName}\tversion:${V}`
  const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), kp.privateKey)
  return b64(`untrusted comment: signature from tauri secret key\n${b64(Buffer.concat([Buffer.from('ED'), keyId, sig]))}\ntrusted comment: ${trusted}\n${b64(global)}\n`)
}

const SKILL_MD = '---\nversion: 3\n---\n說明\n'
const SKILL = JSON.stringify({ version: 3, sha256: sha256(Buffer.from(SKILL_MD)) })
const exeUrl = v => `https://asnmessenger.web.app/update/ASN_${v}_x64-setup.exe`
const latestOf = v => `${JSON.stringify({ version: v, notes: '- 舊', pub_date: '2026-11-20T00:00:00.000Z', platforms: { 'windows-x86_64': { signature: 'V0lO', url: exeUrl(v) } } }, null, 2)}\n`
const indexOf = v => `<html>\n<body>\n<section id="download">\n  <div>\n        <a class="btn" href="${exeUrl(v)}">下載 Windows 版</a>\n  </div>\n</section>\n</body>\n</html>\n`

function repo(siteVersion) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-'))
  const work = path.join(root, 'work'), origin = path.join(root, 'origin.git')
  const run = (cwd, ...a) => {
    const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}：${r.stderr}`)
    return r.stdout
  }
  run(root, 'init', '-q', '--bare', '-b', 'main', origin)
  run(root, 'clone', '-q', origin, work)
  const files = {
    [LATEST]: latestOf(siteVersion), [INDEX]: indexOf(siteVersion),
    'release/FIREBASE_TOOLS_VERSION': '15.35.0\n',
    'app/CHANGELOG.md': `# ASN\n\n## ${V}（2026-11-21）\n- 新功能：甲\n`,
    'app/src-tauri/tauri.conf.json': JSON.stringify({ plugins: { updater: { pubkey: PUBKEY } } }),
    [SKILL_JSON]: SKILL, [SKILL_DOC]: SKILL_MD, [MARK]: 'tag\n', [GONE]: 'gone\n',
    [WORKFLOW]: 'name: desktop\n', [LINUX_WORKFLOW]: 'name: linux\n',
  }
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(work, ...rel.split('/'))
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, text)
  }
  run(work, 'add', '-A')
  run(work, 'commit', '-q', '-m', 'init')
  run(work, 'tag', `v${V}`)
  run(work, 'tag', `linux-v${V}`)
  run(work, 'push', '-q', 'origin', 'main', '--tags')
  const git = args => run(work, ...args)
  const onMain = rel => { git(['fetch', '-q', 'origin']); return git(['show', `origin/main:${rel}`]) }
  return { root, work, git, onMain, sha: git(['rev-parse', 'HEAD']).trim(), head: () => { git(['fetch', '-q', 'origin']); return git(['rev-parse', 'origin/main']).trim() } }
}

function world({ linux, siteVersion, release, releaseLine }) {
  const r = repo(siteVersion)
  const tag = linux ? `linux-v${V}` : `v${V}`
  const exe = Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(900)])
  const linuxFiles = [APP, DEB, ...BRIDGES].map(name => ({ name, data: Buffer.concat([Buffer.from(name), crypto.randomBytes(500)]) }))
  const sums = list => ({ name: 'SHA256SUMS.txt', data: Buffer.from(list.map(f => `${sha256(f.data)}  ${f.name}\n`).join('')) })
  const draft = { version: V, date: '2026-11-21', commit: r.sha.slice(0, 8), items: ['新功能：甲'], platforms: ['官網'] }
  const zips = linux
    ? [['asn-linux-unsigned', buildZip([...linuxFiles, sums(linuxFiles)])]]
    : [['asn-installer-unsigned', buildZip([{ name: EXE, data: exe }, sums([{ name: EXE, data: exe }])])], ['asn-site-draft', buildZip([{ name: 'site-record-draft.json', data: Buffer.from(JSON.stringify(draft)) }])]]
  const artifacts = zips.map(([name, zip], id) => ({ id, name, expired: false, digest: `sha256:${sha256(zip)}`, workflow_run: { id: 555, head_sha: r.sha } }))
  const row = { id: 555, path: linux ? LINUX_WORKFLOW : WORKFLOW, event: 'push', head_sha: r.sha, head_branch: tag, conclusion: 'success', run_attempt: 1 }
  const s = { assets: new Map(release ?? []), public: !!release, writes: [], signed: [], calls: [], logs: [], seen: [], deploys: 0, deployFails: false, pushFails: false, stamp: 0 }
  const gh = args => {
    const j = args.join(' ')
    if (j === 'auth status' || args[0] === 'attestation') return ''
    if (args[0] === 'release' && args[1] === 'view') {
      if (!s.public) throw new Error('release not found\n')
      return JSON.stringify({ tagName: `v${V}`, isDraft: false, assets: [...s.assets].map(([name, data]) => ({ name, size: data.length })) })
    }
    if (args[0] === 'release') {
      s.writes.push(j)
      if (args[1] !== 'upload') throw new Error(`不該動 Release：${j}`)
      s.assets.set(path.basename(args[3]), fs.readFileSync(args[3]))
      return ''
    }
    if (/\/runs\?/.test(j)) return JSON.stringify({ workflow_runs: [row] })
    if (/\/artifacts\?/.test(j)) return JSON.stringify({ artifacts })
    throw new Error(`假 gh 不認得：${j}`)
  }
  const fetchFn = async url => {
    const u = new URL(url)
    const name = decodeURIComponent(u.pathname.split('/').pop())
    const page = { '/update/latest.json': () => r.onMain(LATEST), '/': () => r.onMain(INDEX), '/skill/version.json': () => r.onMain(SKILL_JSON), '/skill/asn-cloud-agent.md': () => r.onMain(SKILL_DOC) }[u.pathname]
    const body = u.hostname !== 'github.com' && page ? page() : s.assets.get(name)
    if (body === undefined) return { ok: false, status: 404 }
    const buf = Buffer.from(body)
    return { ok: true, status: 200, text: async () => buf.toString('utf8'), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) }
  }
  const deps = {
    repoRoot: r.work, releaseLine, gh, fetchFn, log: m => s.logs.push(m), now: () => Date.parse('2026-11-21T00:00:00Z'), sleep: async () => {}, onlineAttempts: 2, onlineIntervalMs: 1,
    git: args => { if (s.pushFails && args[0] === 'push') throw new Error('rejected'); return r.git(args) },
    mkTmp: () => fs.mkdtempSync(path.join(r.root, 'tmp-')),
    ghDownloadArtifact: (id, dest) => fs.writeFileSync(dest, zips[id][1]),
    ghDownload: () => {},
    asnCli: async args => { s.calls.push(args.slice(0, 2).join(' ')); return { status: 0 } },
    firebase: async ({ args, cwd }) => {
      if (args[0] === 'login:list') return 'dev@example.com'
      const text = rel => { const f = path.join(cwd, ...rel.split('/')); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null }
      s.seen.push({ cwd, script: text(`../${MARK}`), skill: text('public/skill/version.json'), added: text('public/new.txt'), gone: text('public/gone.txt'), latest: text('public/update/latest.json') })
      if (s.deployFails) throw new Error('deploy failed')
      s.deploys++
      return ''
    },
    signer: {
      check: async () => ({ ok: true }),
      sign: async file => {
        s.signed.push(path.basename(file))
        fs.writeFileSync(`${file}.sig`, minisign(fs.readFileSync(file), path.basename(file), ++s.stamp))
        return `${file}.sig`
      },
    },
    publishRelease: async args => {
      if (s.public) return publishRelease(args)
      for (const f of args.files) s.assets.set(f.name, fs.readFileSync(f.file))
      s.public = true
    },
    runTests: () => ({ ok: true }),
  }
  const flags = linux ? ['--platform', 'linux', '--tag', tag] : ['--tag', tag, '--with-play', 'no']
  const publish = (...extra) => localSignPublish(parseArgs([...flags, '--room', 'room-1', ...extra]), deps)
  return { r, s, publish }
}

const forget = s => { s.signed.length = 0; s.writes.length = 0; s.calls.length = 0; s.deployFails = false }
const hintOf = (s, platform, tag) => sameVersionRerunHint({ stdout: s.logs.join('\n'), platform, tag })

test('#3584 電腦版：推主線後部署失敗，切回標籤加 --same-version 重跑——不重簽、不重傳，接著部署與核對', async () => {
  const { r, s, publish } = world({ linux: false, siteVersion: OLD })
  s.deployFails = true
  const first = await publish()
  assert.equal(first.failedStep, 9, first.error)
  assert.equal(JSON.parse(r.onMain(LATEST)).version, V)
  assert.match(hintOf(s, 'desktop', `v${V}`), /--same-version/)
  const pushed = r.head()
  forget(s)
  r.git(['checkout', '-q', '--detach', `v${V}`])
  const again = await publish('--same-version')
  assert.equal(again.ok, true, again.error)
  assert.deepEqual([s.signed, s.writes], [[], []])
  assert.equal(s.deploys, 1)
  assert.deepEqual(again.completed.filter(c => /部署|核對|版本紀錄/.test(c)), ['9 firebase 部署', '10 線上核對', '11 官網版本紀錄'])
  assert.equal(r.head(), pushed)
  assert.equal(JSON.parse(r.onMain(LATEST)).platforms['windows-x86_64'].signature, s.assets.get(`${EXE}.sig`).toString('utf8').trim())
})

test('#3584 Linux：Release 已有檔、主線 latest.json 已有 Linux 項，重跑不重簽、不重傳，接著部署與核對', async () => {
  const desktop = [[EXE, Buffer.from('win-exe')], [`${EXE}.sig`, Buffer.from('win-sig')]]
  const { r, s, publish } = world({ linux: true, siteVersion: V, release: desktop })
  s.deployFails = true
  const first = await publish()
  assert.equal(first.failedStep, 8, first.error)
  assert.ok(JSON.parse(r.onMain(LATEST)).platforms['linux-x86_64'])
  assert.equal(hintOf(s, 'linux', `linux-v${V}`), '')
  const pushed = r.head()
  forget(s)
  const again = await publish()
  assert.equal(again.ok, true, again.error)
  assert.deepEqual([s.signed, s.writes], [[], []])
  assert.equal(s.deploys, 1)
  assert.deepEqual(again.completed.filter(c => /部署|核對/.test(c)), ['8 firebase 部署', '9 線上核對'])
  assert.equal(r.head(), pushed)
})

function putLinuxOnMain(r, version) {
  const url = linuxUrl(version, appImageName(version))
  const latest = mergeLinuxLatest({ latestText: r.onMain(LATEST), version, signature: 'TElOVVg=', url }).text
  const index = patchLinuxLinks(r.onMain(INDEX), version)
  r.git(['checkout', '-q', '--detach', 'origin/main'])
  fs.writeFileSync(path.join(r.work, ...LATEST.split('/')), latest)
  fs.writeFileSync(path.join(r.work, ...INDEX.split('/')), index)
  r.git(['commit', '-q', '-m', 'linux', '--', LATEST, INDEX])
  r.git(['push', '-q', 'origin', 'HEAD:main'])
  r.git(['checkout', '-q', '--detach', `v${V}`])
  return { url, index }
}

test('#3564 電腦版：換新版時，主線上舊版的 Linux 項照 #1964 拿掉、流程照常走完', async () => {
  const { r, s, publish } = world({ linux: false, siteVersion: OLD })
  putLinuxOnMain(r, OLD)
  const res = await publish()
  assert.equal(res.ok, true, res.error)
  const onMain = JSON.parse(r.onMain(LATEST))
  assert.equal(onMain.version, V)
  assert.deepEqual(Object.keys(onMain.platforms), ['windows-x86_64'])
  assert.deepEqual(Object.keys(res.latest.platforms), ['windows-x86_64'])
  assert.equal(s.logs.some(l => l.includes('Linux 項已暫時移除')), true, s.logs.join('\n'))
})

test('#3564 電腦版：同版的 Linux 已併進主線後重跑，Linux 項與首頁連結留著、不報暫時移除', async () => {
  const { r, s, publish } = world({ linux: false, siteVersion: OLD })
  const first = await publish()
  assert.equal(first.ok, true, first.error)
  const { url, index } = putLinuxOnMain(r, V)
  const pushed = r.head()
  forget(s)
  s.logs.length = 0
  const again = await publish('--same-version')
  assert.equal(again.ok, true, again.error)
  assert.deepEqual(JSON.parse(r.onMain(LATEST)).platforms['linux-x86_64'], { signature: 'TElOVVg=', url })
  assert.equal(r.onMain(INDEX), index)
  assert.deepEqual(again.latest.platforms['linux-x86_64'], { signature: 'TElOVVg=', url })
  assert.equal(s.logs.some(l => l.includes('暫時移除')), false, s.logs.join('\n'))
  assert.equal(r.head(), pushed)
})

const SKILL_MD_4 = '---\nversion: 4\n---\n新說明\n'
const SKILL_4 = JSON.stringify({ version: 4, sha256: sha256(Buffer.from(SKILL_MD_4)) })

function ship(r, linux) {
  const write = (rel, text) => fs.writeFileSync(path.join(r.work, ...rel.split('/')), text)
  r.git(['checkout', '-q', '--detach', `v${V}`])
  write(MARK, 'line\n')
  r.git(['commit', '-q', '-a', '-m', 'hotfix'])
  r.git(['push', '-q', 'origin', `HEAD:refs/heads/release/${V}`])
  const line = r.git(['rev-parse', 'HEAD']).trim()
  r.git(['checkout', '-q', 'main'])
  write(MARK, 'main\n')
  write(SKILL_JSON, SKILL_4)
  write(SKILL_DOC, SKILL_MD_4)
  write('site_official/public/new.txt', 'new\n')
  fs.rmSync(path.join(r.work, ...GONE.split('/')))
  r.git(['add', '-A'])
  r.git(['commit', '-q', '-m', 'main moves on'])
  r.git(['push', '-q', 'origin', 'HEAD:main'])
  r.git(['checkout', '-q', '--detach', linux ? line : `v${V}`])
  return r.git(['rev-parse', 'HEAD']).trim()
}

const at = r => [r.git(['rev-parse', 'HEAD']).trim(), r.git(['status', '--porcelain']).trim()]
const desktopAssets = [[EXE, Buffer.from('win-exe')], [`${EXE}.sig`, Buffer.from('win-sig')]]

for (const linux of [false, true]) {
  const options = linux ? { linux, siteVersion: V, release: desktopAssets } : { linux, siteVersion: OLD }
  test(`#3564 ${linux ? 'Linux' : '電腦版'}：有發布線時，部署用主線的 site_official/ 配發布線的腳本，原工作樹不動`, async () => {
    const { r, s, publish } = world({ ...options, releaseLine: true })
    const head = ship(r, linux)
    const res = await publish()
    assert.equal(res.ok, true, res.error)
    assert.equal(s.seen.length, 1)
    const [d] = s.seen
    assert.deepEqual([d.script, d.skill, d.added, d.gone], ['line\n', SKILL_4, 'new\n', null])
    assert.equal(d.latest, r.onMain(LATEST))
    assert.deepEqual(at(r), [head, ''])
    assert.equal(fs.existsSync(d.cwd), false)
  })
}

test('#3564 有發布線時部署失敗：暫存工作樹清掉、原工作樹停在標籤，直接加 --same-version 重跑得完', async () => {
  const { r, s, publish } = world({ linux: false, siteVersion: OLD, releaseLine: true })
  const head = ship(r, false)
  s.deployFails = true
  const first = await publish()
  assert.equal(first.failedStep, 9, first.error)
  assert.equal(fs.existsSync(s.seen[0].cwd), false)
  assert.equal(r.git(['worktree', 'list']).trim().split('\n').length, 1)
  assert.deepEqual(at(r), [head, ''])
  forget(s)
  const again = await publish('--same-version')
  assert.equal(again.ok, true, again.error)
  assert.equal(s.seen[1].script, 'line\n')
})

test('#3564 開關關著：就算遠端有同版的線，部署照舊在原工作樹、切到主線', async () => {
  const { r, s, publish } = world({ linux: false, siteVersion: OLD, releaseLine: false })
  ship(r, false)
  const res = await publish()
  assert.equal(res.ok, true, res.error)
  const [d] = s.seen
  assert.equal(path.resolve(d.cwd), path.resolve(r.work, 'site_official'))
  assert.equal(d.script, 'main\n')
  assert.equal(at(r)[0], r.head())
})

function workflowsMoveOnMain(r) {
  r.git(['checkout', '-q', 'main'])
  for (const rel of [WORKFLOW, LINUX_WORKFLOW]) fs.writeFileSync(path.join(r.work, ...rel.split('/')), 'name: changed on main\n')
  r.git(['commit', '-q', '-a', '-m', 'workflow moves on'])
  r.git(['push', '-q', 'origin', 'HEAD:main'])
}

const prepare = (r, linux) => prepareWorktree({
  git: args => spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: r.work, encoding: 'utf8' }),
  readFile: f => fs.readFileSync(f, 'utf8'), repoRoot: r.work, releaseLine: true, exists: () => true,
}, { platform: linux ? 'linux' : 'desktop', tag: linux ? `linux-v${V}` : `v${V}` })

for (const linux of [false, true]) {
  const options = linux ? { linux, siteVersion: V, release: desktopAssets } : { linux, siteVersion: OLD }
  test(`#3564 演練 ${linux ? 'Linux' : '電腦版'}：切線後主線併了改 release/、site_official/、發版流程檔的提交，自動發佈備好工作樹仍跑到底`, async () => {
    const { r, s, publish } = world({ ...options, releaseLine: true })
    const start = ship(r, linux)
    workflowsMoveOnMain(r)
    const ready = prepare(r, linux)
    assert.equal(ready.ok, true, ready.why)
    assert.deepEqual(at(r), [start, ''])
    const res = await publish()
    assert.equal(res.ok, true, res.error)
    assert.deepEqual(s.seen.map(d => [d.script, d.added]), [['line\n', 'new\n']])
    assert.equal(r.onMain(WORKFLOW), 'name: changed on main\n')
  })
}

test('#3564 演練對照：開關關著時，切線後主線改了發版流程檔，同一版停在來源綁定', async () => {
  const { r, s, publish } = world({ linux: false, siteVersion: OLD, releaseLine: false })
  ship(r, false)
  workflowsMoveOnMain(r)
  r.git(['checkout', '-q', '--detach', `v${V}`])
  const res = await publish()
  assert.equal(res.failedStep, 1, res.error)
  assert.match(res.error, /位元組不相同/)
  assert.deepEqual(s.seen, [])
})

test('#3584 電腦版：推主線被拒（還沒推進去）不帶重跑指令', async () => {
  const { s, publish } = world({ linux: false, siteVersion: OLD })
  s.pushFails = true
  const res = await publish()
  assert.equal(res.failedStep, 8, res.error)
  assert.equal(hintOf(s, 'desktop', `v${V}`), '')
})
