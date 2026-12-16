// ci_linux_site_push.mjs（#2022 2022-5）與電腦版推送（#2805）：用本機 bare 當遠端的真 git 整合，不碰網路、不碰 token。
// 重點：兩邊共用同兩個網站檔，各自只換自己那一項，不能洗掉同一版另一邊已發出去的項。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { SITE_FILES, realGit, run } from '../../../release/ci_site_push.mjs'
import { linuxTransform } from '../../../release/ci_linux_site_push.mjs'
import { patchLinuxLinks, keepSameVersionLinux, linuxUrlOld, appImageName } from '../../../release/linux_latest_lib.mjs'

const V = '0.2.48'
const WIN = sig => ({ signature: sig, url: 'https://x/win.exe' })
const LIN = (sig, url = 'https://myasn.app/update/ASN_0.2.48_amd64.AppImage') => ({ signature: sig, url })
const latest = (version, platforms) => `${JSON.stringify({ version, notes: 'n', platforms }, null, 2)}\n`
const INDEX = '<section id="download">\n  <a href="w">下載 Windows 版</a>\n</section>\n'
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const onlineFetch = v => async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ version: v }) })

/** 遠端 main 先有 mainLatest／mainIndex；artifact 資料夾放 Linux 版產的 latest.json（含 windows 與 linux 項）與 index.html */
function setup({ mainLatest = latest(V, { 'windows-x86_64': WIN('w1') }), mainIndex = INDEX, artLatest = latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1') }), artIndex = 'ART-INDEX' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-linux-site-'))
  const remote = path.join(tmp, 'remote.git'), work = path.join(tmp, 'work'), other = path.join(tmp, 'other'), inDir = path.join(tmp, 'in')
  fs.mkdirSync(remote); sh(remote, 'init', '--bare', '-b', 'main')
  sh(tmp, 'clone', remote, work)
  sh(work, 'config', 'user.name', 't'); sh(work, 'config', 'user.email', 't@x')
  fs.mkdirSync(path.join(work, 'site_official/public/update'), { recursive: true })
  fs.writeFileSync(path.join(work, SITE_FILES[0]), mainLatest); fs.writeFileSync(path.join(work, SITE_FILES[1]), mainIndex)
  sh(work, 'add', '-A'); sh(work, 'commit', '-m', 'init'); sh(work, 'push', 'origin', 'HEAD:main')
  sh(tmp, 'clone', remote, other); sh(other, 'config', 'user.name', 'o'); sh(other, 'config', 'user.email', 'o@x')
  fs.mkdirSync(inDir); fs.writeFileSync(path.join(inDir, 'latest.json'), artLatest); fs.writeFileSync(path.join(inDir, 'index.html'), artIndex)
  const deps = git => ({ git, fetchFn: onlineFetch(V), log: () => {}, transform: linuxTransform(V), readFile: p => fs.readFileSync(path.resolve(work, p), 'utf8'), writeFile: (p, t) => fs.writeFileSync(path.resolve(work, p), t), exists: p => fs.existsSync(path.resolve(work, p)) })
  const real = realGit({ token: 'tok', cwd: work, out: () => {} })
  const show = f => sh(remote, 'show', `main:${f}`)
  const head = () => sh(remote, 'rev-parse', 'main').trim()
  return { tmp, work, other, remote, opts: { version: V, files: inDir }, deps, real, show, head, done: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}
const platforms = s => JSON.parse(s.show(SITE_FILES[0])).platforms

test('首次：main 有 windows 項、沒有 linux 項 → 推上 linux 項，windows 項與其他欄位不變，首頁加了 Linux 連結', async () => {
  const s = setup()
  const r = await run(s.opts, s.deps(s.real))
  assert.equal(r.pushed, true)
  assert.deepEqual(platforms(s), { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1') })
  assert.equal(JSON.parse(s.show(SITE_FILES[0])).notes, 'n')
  assert.match(s.show(SITE_FILES[1]), /下載 AppImage/)
  assert.doesNotMatch(s.show(SITE_FILES[1]), /ART-INDEX/, '首頁不是整檔覆蓋')
  s.done()
})

test('寫進 main 的 linux 項只有 signature 與 url 兩欄（artifact 多帶的欄位不進 main）；電腦版項與頂層欄位原樣保留', async () => {
  const art = latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': { ...LIN('l1'), extra: '外來欄位' } })
  const s = setup({ artLatest: art })
  await run(s.opts, s.deps(s.real))
  const got = JSON.parse(s.show(SITE_FILES[0]))
  assert.deepEqual(Object.keys(got.platforms['linux-x86_64']).sort(), ['signature', 'url'])
  assert.deepEqual(got, { version: V, notes: 'n', platforms: { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1') } })
  s.done()
})

test('競態：推送被拒、這時電腦版同版重跑改了 windows 項 → 第 2 輪結果同時有新的 windows 項與 linux 項', async () => {
  const s = setup()
  let raced = false
  const git = (args, o) => {
    if (args[0] === 'push' && !raced) {
      raced = true
      fs.writeFileSync(path.join(s.other, SITE_FILES[0]), latest(V, { 'windows-x86_64': WIN('w2') }))
      sh(s.other, 'add', '-A'); sh(s.other, 'commit', '-m', 'win rerun'); sh(s.other, 'push', 'origin', 'HEAD:main')
    }
    return s.real(args, o)
  }
  const r = await run(s.opts, s.deps(git))
  assert.deepEqual(r, { pushed: true, attempts: 2 })
  assert.deepEqual(platforms(s), { 'windows-x86_64': WIN('w2'), 'linux-x86_64': LIN('l1') })
  s.done()
})

test('版本不對就停、不推：main 版本比這次高、main 版本比這次低（電腦版還沒發）、main 沒有 windows 項', async () => {
  for (const [mainLatest, want] of [
    [latest('0.2.49', { 'windows-x86_64': WIN('w1') }), /倒退|不是這次的/],
    [latest('0.2.47', { 'windows-x86_64': WIN('w1') }), /請先發電腦版/],
    [latest(V, {}), /請先發電腦版/],
  ]) {
    const s = setup({ mainLatest }), before = s.head()
    await assert.rejects(run(s.opts, s.deps(s.real)), want)
    assert.equal(s.head(), before)
    s.done()
  }
})

test('重跑：main 已有相同的 linux 項 → pushed:false、不產生新提交；已有不同的 linux 項 → 停、不覆蓋', async () => {
  const s = setup({ mainLatest: latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1') }), mainIndex: INDEX })
  await run(s.opts, s.deps(s.real))
  const head = s.head()
  const r = await run(s.opts, s.deps(s.real))
  assert.equal(r.pushed, false)
  assert.equal(s.head(), head)
  s.done()
  const d = setup({ mainLatest: latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('別的簽章') }) }), before = d.head()
  await assert.rejects(run(d.opts, d.deps(d.real)), /已有不同的 linux-x86_64 項：不覆蓋/)
  assert.equal(d.head(), before)
  d.done()
})

test('外來內容不上 main：artifact 的 linux 項網址指到別的檔名／別的網域／別的版本、簽章是空白 → 丟錯、main 不變', async () => {
  const ok = 'https://asnmessenger.web.app/update/'
  for (const [linux, want] of [
    [LIN('l1', `${ok}ASN_0.2.48_amd64.deb`), /下載網址不對/],
    [LIN('l1', 'https://evil.example/update/ASN_0.2.48_amd64.AppImage'), /下載網址不對/],
    [LIN('l1', `${ok}ASN_0.2.47_amd64.AppImage`), /下載網址不對/],
    [LIN('   '), /簽章是空的/],
  ]) {
    const s = setup({ artLatest: latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': linux }) }), before = s.head()
    await assert.rejects(run(s.opts, s.deps(s.real)), want)
    assert.equal(s.head(), before)
    s.done()
  }
})

test('空檔：artifact 的 latest.json 或 index.html 是 0 位元組 → 丟錯、不推', async () => {
  for (const [o, want] of [[{ artLatest: '' }, /latest\.json 是空的/], [{ artIndex: '' }, /index\.html 是空的/]]) {
    const s = setup(o), before = s.head()
    await assert.rejects(run(s.opts, s.deps(s.real)), want)
    assert.equal(s.head(), before)
    s.done()
  }
})

// ---- #2805 反方向：電腦版（不給 transform）重跑，不能洗掉同一版已發出去的 Linux 項
const DESK_INDEX = '<section id="download">\n  <a href="w2">下載 Windows 版</a>\n</section>\n'
const desk = (version = V) => ({ artLatest: latest(version, { 'windows-x86_64': WIN('w2') }), artIndex: DESK_INDEX })
const deskDeps = (s, git = s.real) => ({ ...s.deps(git), transform: undefined })
const BOTH = latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1') })
const MAIN_BOTH = { mainLatest: BOTH, mainIndex: patchLinuxLinks(INDEX, V) }

test('#2805 同一版 Linux 已在 main，電腦版重跑 → windows 項換新、linux 項與首頁連結仍在；同一份 artifact 再跑不產生新提交', async () => {
  const s = setup({ ...MAIN_BOTH, ...desk() })
  assert.equal((await run(s.opts, deskDeps(s))).pushed, true)
  assert.deepEqual(platforms(s), { 'windows-x86_64': WIN('w2'), 'linux-x86_64': LIN('l1') })
  assert.match(s.show(SITE_FILES[1]), /href="w2"/)
  assert.match(s.show(SITE_FILES[1]), /ASN_0\.2\.48_amd64\.AppImage.*ASN_0\.2\.48_amd64\.deb/)
  const head = s.head()
  assert.equal((await run(s.opts, deskDeps(s))).pushed, false)
  assert.equal(s.head(), head)
  s.done()
})

test('#2805 競態：電腦版推送被拒、這時同版 Linux 剛推上 → 第 2 輪結果兩項都在', async () => {
  const s = setup(desk())
  let raced = false
  const git = (args, o) => {
    if (args[0] === 'push' && !raced) {
      raced = true
      fs.writeFileSync(path.join(s.other, SITE_FILES[0]), BOTH)
      sh(s.other, 'add', '-A'); sh(s.other, 'commit', '-m', 'linux'); sh(s.other, 'push', 'origin', 'HEAD:main')
    }
    return s.real(args, o)
  }
  assert.deepEqual(await run(s.opts, deskDeps(s, git)), { pushed: true, attempts: 2 })
  assert.deepEqual(platforms(s), { 'windows-x86_64': WIN('w2'), 'linux-x86_64': LIN('l1') })
  assert.match(s.show(SITE_FILES[1]), /下載 AppImage/)
  s.done()
})

test('#2805 版號往前（下一版電腦版）→ 舊版的 linux 項拿掉、首頁照 artifact（#1964）', async () => {
  const s = setup({ ...MAIN_BOTH, ...desk('0.2.49') })
  await run({ ...s.opts, version: '0.2.49' }, deskDeps(s))
  assert.deepEqual(platforms(s), { 'windows-x86_64': WIN('w2') })
  assert.equal(s.show(SITE_FILES[1]), DESK_INDEX)
  s.done()
})

test('#2805 main 上同版的 linux 項網址不是這一版的 AppImage → 停、main 不變（不照抄也不拿掉）', async () => {
  const odd = latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1', 'https://asnmessenger.web.app/update/ASN_0.2.47_amd64.AppImage') })
  const s = setup({ mainLatest: odd, ...desk() }), before = s.head()
  await assert.rejects(run(s.opts, deskDeps(s)), /不是這一版的 AppImage/)
  assert.equal(s.head(), before)
  s.done()
})

test('#3943 舊網址被接受：main 同版 linux 項是舊網域網址 → 照樣帶進、寫出時正規化為新網域', () => {
  const oldUrl = linuxUrlOld(V, appImageName(V))
  assert.equal(oldUrl, 'https://asnmessenger.web.app/update/ASN_0.2.48_amd64.AppImage')
  const mainText = latest(V, { 'windows-x86_64': WIN('w1'), 'linux-x86_64': LIN('l1', oldUrl) })
  const r = keepSameVersionLinux({ version: V, latestText: latest(V, { 'windows-x86_64': WIN('w2') }), indexText: INDEX, mainText })
  assert.equal(r.kept, true)
  assert.deepEqual(JSON.parse(r.latestText).platforms['linux-x86_64'], LIN('l1'))
})
