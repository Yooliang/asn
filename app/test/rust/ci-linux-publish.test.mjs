// release/ci_linux_publish.mjs（#2022 ③④）：Linux 版附加到既有 Release、產官網檔。全部注入假 gh 與假 fetch，不連網、不碰真金鑰。
// 重點：前提不成立（電腦版沒發）時，在任何上傳之前就停，假 gh 的上傳呼叫次數必須是 0。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { run, parseArgs, realGit, WAIT_INTERVAL_MS, WAIT_LIMIT } from '../../../release/ci_linux_publish.mjs'
import { StepError, mergeLinuxLatest, LATEST_PATH, INDEX_PATH } from '../../../release/linux_latest_lib.mjs'
import { loadWorkflow } from '../helpers/workflow-model.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const V = '0.2.38'
const APP = `ASN_${V}_amd64.AppImage`
const DEB = `ASN_${V}_amd64.deb`
const sha = b => crypto.createHash('sha256').update(b).digest('hex')
// 橋與指令列一起發（#2863）
const BRIDGES = [`asn-bridge_${V}_linux_x86_64`, `asn-bridge_${V}_linux_aarch64`, `asn-cli_${V}_linux_x86_64`, `asn-cli_${V}_linux_aarch64`]
const BUFS = { [APP]: Buffer.from('appimage-bytes'), [DEB]: Buffer.from('deb-bytes'), [`${APP}.sig`]: Buffer.from('sig-text\n') }
for (const n of BRIDGES) { BUFS[n] = Buffer.from(`bytes-of-${n}`); BUFS[`${n}.sig`] = Buffer.from(`sig-of-${n}\n`) }
const INDEX = '<section id="download">\n  <a href="x">下載 Windows 版</a>\n</section>\n'
const sums = (names, bufs = BUFS) => `${names.map(n => `${sha(bufs[n])}  ${n}`).join('\n')}\n`

function fixture({ latest = { version: V, platforms: { 'windows-x86_64': { signature: 'w', url: 'u' } } }, tamperDeb = false, over = {} } = {}) {
  const d = tmpDir('ci-linux-publish-')
  const w = (rel, data) => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), data) }
  const sg = { ...BUFS, [APP]: over.signedApp ?? BUFS[APP], [`${APP}.sig`]: over.sig ?? BUFS[`${APP}.sig`] }
  const un = { ...BUFS, [APP]: over.unsignedApp ?? BUFS[APP], [DEB]: over.deb ?? BUFS[DEB] }
  w(`signed/${APP}`, sg[APP]); w(`signed/${APP}.sig`, sg[`${APP}.sig`]); w('signed/SHA256SUMS.txt', sums([APP, DEB, ...BRIDGES], sg))
  for (const n of BRIDGES) { w(`signed/${n}`, sg[n]); w(`signed/${n}.sig`, sg[`${n}.sig`]); w(`unsigned/${n}`, un[n]) }
  w(`unsigned/${APP}`, un[APP]); w(`unsigned/${DEB}`, tamperDeb ? 'tampered' : un[DEB]); w('unsigned/SHA256SUMS.txt', sums([APP, DEB, ...BRIDGES], un))
  w('main/latest.json', JSON.stringify(latest)); w('main/index.html', INDEX)
  return { d, opts: { version: V, signedDir: path.join(d, 'signed'), unsignedDir: path.join(d, 'unsigned'), index: path.join(d, 'main/index.html'), latest: path.join(d, 'main/latest.json'), out: path.join(d, 'out') } }
}
/** release＝null 表示 Release 不存在（gh 回 not found） */
function fakeGh(release) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'release' && args[1] === 'view') { if (!release) throw new Error('release not found'); return JSON.stringify(release) }
    if (args[0] === 'release' && args[1] === 'upload') return ''
    throw new Error(`沒預期的 gh 呼叫：${args.join(' ')}`)
  }
  gh.uploads = () => calls.filter(a => a[0] === 'release' && a[1] === 'upload').length
  return gh
}
const fakeFetch = async url => { const buf = BUFS[decodeURIComponent(url.split('/').pop())]; return { ok: !!buf, status: buf ? 200 : 404, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) } }
const PUBLIC = { tagName: `v${V}`, isDraft: false, assets: [{ name: `ASN_${V}_x64-setup.exe`, size: 1 }] }

test('全綠：附加 deb（取自 unsigned 包）、AppImage、兩個 asn-bridge、兩個 asn-cli 與各自的 .sig 共十一個檔，並產 latest.json 與 index.html', async () => {
  const { opts } = fixture()
  assert.ok(!fs.existsSync(path.join(opts.signedDir, DEB)), 'signed 包沒有 deb')
  const gh = fakeGh(PUBLIC)
  const r = await run(opts, { gh, fetchFn: fakeFetch })
  assert.equal(gh.uploads(), 11)
  const before = JSON.parse(fs.readFileSync(opts.latest, 'utf8'))
  assert.equal(fs.readFileSync(path.join(opts.out, 'latest.json'), 'utf8'), mergeLinuxLatest({ latestText: JSON.stringify(before), version: V, signature: 'sig-text', url: `https://myasn.app/update/${APP}` }).text)
  assert.ok(!fs.readFileSync(path.join(opts.out, 'index.html'), 'utf8').includes('asn-bridge'))
  const latest = JSON.parse(fs.readFileSync(path.join(opts.out, 'latest.json'), 'utf8'))
  assert.equal(latest.platforms['linux-x86_64'].signature, 'sig-text')
  assert.ok(latest.platforms['linux-x86_64'].url.endsWith(APP))
  assert.ok(latest.platforms['windows-x86_64'])
  assert.ok(fs.readFileSync(path.join(opts.out, 'index.html'), 'utf8').includes(DEB))
  assert.equal(r.latest.version, V)
})

for (const [name, mk, want] of [
  ['版本不符（官網還是舊版）', () => ({ fx: fixture({ latest: { version: '0.2.37', platforms: { 'windows-x86_64': { signature: 'w', url: 'u' } } } }), rel: PUBLIC }), /請先發電腦版/],
  ['latest.json 沒有 windows 項', () => ({ fx: fixture({ latest: { version: V, platforms: {} } }), rel: PUBLIC }), /先發電腦版/],
  ['Release 不存在', () => ({ fx: fixture(), rel: null }), /不存在.*請先發電腦版/],
  ['Release 仍是草稿', () => ({ fx: fixture(), rel: { ...PUBLIC, isDraft: true } }), /草稿/],
]) {
  test(`電腦版沒發：${name} → 丟白話錯誤，沒有任何上傳、也沒產任何檔`, async () => {
    const { fx, rel } = mk()
    const gh = fakeGh(rel)
    await assert.rejects(run(fx.opts, { gh, fetchFn: fakeFetch, sleep: async () => {}, refresh: () => {} }), e => e instanceof StepError && want.test(e.message))
    assert.equal(gh.uploads(), 0)
    assert.ok(!fs.existsSync(fx.opts.out))
  })
}

test('SHA256SUMS 不符（unsigned 包的 deb 被改過）→ 停、不上傳', async () => {
  const { opts } = fixture({ tamperDeb: true })
  const gh = fakeGh(PUBLIC)
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), /sha256 與 SHA256SUMS\.txt 不符/)
  assert.equal(gh.uploads(), 0)
})

test('Release 上已有同名檔 → 停、不覆蓋、不上傳', async () => {
  const { opts } = fixture()
  const gh = fakeGh({ ...PUBLIC, assets: [{ name: DEB, size: 9 }] })
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), /已經有 .*deb.*不覆蓋/)
  assert.equal(gh.uploads(), 0)
})

test('Release 上已有同名的 asn-bridge 或它的 .sig → 停在產官網檔之前、不上傳（#2863）', async () => {
  for (const name of BRIDGES.flatMap(n => [n, `${n}.sig`])) {
    const { opts } = fixture()
    const gh = fakeGh({ ...PUBLIC, assets: [{ name, size: 9 }] })
    await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), e => e.message.includes(`已經有 ${name}：不覆蓋`))
    assert.equal(gh.uploads(), 0, name)
    assert.ok(!fs.existsSync(path.join(opts.out, 'latest.json')), `${name}：前提檢查沒過就不該有任何產出`)
  }
})

test('signed 包缺 .sig → 停、不上傳；參數缺漏與不認得的參數會報錯', async () => {
  const { opts } = fixture()
  fs.rmSync(path.join(opts.signedDir, `${APP}.sig`))
  const gh = fakeGh(PUBLIC)
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }))
  assert.equal(gh.uploads(), 0)
  assert.throws(() => parseArgs(['--version', V]), /要給/)
  assert.throws(() => parseArgs(['--nope', 'x']), /不認得/)
})

test('簽章前後 AppImage 不同（signed 與 unsigned 兩包各自對得上自己的 SHA256SUMS）→ 停、不上傳', async () => {
  const { opts } = fixture({ over: { unsignedApp: Buffer.from('another-appimage') } })
  const gh = fakeGh(PUBLIC)
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), /signed 與 unsigned 兩包內容不同/)
  assert.equal(gh.uploads(), 0)
})

for (const name of BRIDGES) {
  for (const [what, rm] of [['簽好那包缺執行檔', ['signed', name]], ['簽好那包缺 .sig', ['signed', `${name}.sig`]], ['未簽章那包缺執行檔', ['unsigned', name]]]) {
    test(`#2863 ${name}：${what} → 停、不上傳`, async () => {
      const { opts, d } = fixture()
      fs.rmSync(path.join(d, ...rm))
      const gh = fakeGh(PUBLIC)
      await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), StepError)
      assert.equal(gh.uploads(), 0)
    })
  }
}

test('上傳丟錯要往外丟、原錯誤訊息保留（不被吞掉）', async () => {
  const { opts } = fixture()
  const attach = async () => { throw new Error('上傳炸了：HTTP 502') }
  await assert.rejects(run(opts, { gh: fakeGh(PUBLIC), fetchFn: fakeFetch, attach }), /上傳炸了：HTTP 502/)
})

for (const [name, over, want] of [
  ['AppImage 是空檔', { signedApp: Buffer.alloc(0), unsignedApp: Buffer.alloc(0) }, /是空的/],
  ['deb 是空檔', { deb: Buffer.alloc(0) }, /是空的/],
  ['.sig 是空檔', { sig: Buffer.alloc(0) }, /簽章是空的/],
]) {
  test(`空檔：${name}（SHA256SUMS 配成空檔的雜湊）→ 停、不上傳`, async () => {
    const { opts } = fixture({ over })
    const gh = fakeGh(PUBLIC)
    await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), want)
    assert.equal(gh.uploads(), 0)
  })
}

const realSite = rel => fs.readFileSync(new URL(`../../../site_official/public/${rel}`, import.meta.url), 'utf8')
const desktopLatest = version => `${JSON.stringify({ ...JSON.parse(realSite('update/latest.json')), version, platforms: { 'windows-x86_64': JSON.parse(realSite('update/latest.json')).platforms['windows-x86_64'] } }, null, 2)}\n`

function mainRepos() {
  const root = tmpDir('ci-linux-wait-')
  const desk = path.join(root, 'desk'), job = path.join(root, 'job')
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'pipe' })
  const publish = (version, message) => {
    fs.writeFileSync(path.join(desk, LATEST_PATH), desktopLatest(version))
    git(desk, 'add', '-A'); git(desk, 'commit', '-m', message)
  }
  fs.mkdirSync(path.join(desk, path.dirname(LATEST_PATH)), { recursive: true })
  fs.writeFileSync(path.join(desk, INDEX_PATH), realSite('index.html'))
  git(desk, 'init', '-b', 'main')
  publish('0.2.37', 'old')
  git(root, 'clone', desk, job)
  return { job, publish }
}

test('#4139 電腦版還沒寫到：每次重讀最新 main，電腦版寫上後照常發佈', async () => {
  const { job, publish } = mainRepos()
  const { opts } = fixture()
  const waits = []
  const sleep = async ms => { waits.push(ms); if (waits.length === 2) publish(V, 'desktop') }
  const gh = fakeGh(PUBLIC)
  const back = process.cwd()
  process.chdir(job)
  try {
    const r = await run({ ...opts, latest: LATEST_PATH, index: INDEX_PATH }, { gh, fetchFn: fakeFetch, sleep })
    assert.equal(r.latest.version, V)
  } finally { process.chdir(back) }
  assert.deepEqual(waits, [WAIT_INTERVAL_MS, WAIT_INTERVAL_MS])
  assert.equal(gh.uploads(), 11)
})

test('#4139 電腦版一直沒寫到：等滿上限次數就失敗，沒有任何上傳', async () => {
  const { opts } = fixture({ latest: { version: '0.2.37', platforms: {} } })
  const gh = fakeGh(PUBLIC)
  let waits = 0, refreshes = 0
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch, sleep: async () => { waits++ }, refresh: () => { refreshes++ } }), /請先發電腦版/)
  assert.deepEqual([waits, refreshes, gh.uploads()], [WAIT_LIMIT, WAIT_LIMIT, 0])
})

const windows = { signature: 'w', url: 'u' }
for (const [name, latest, want] of [
  ['官網版本比這次新', { version: '0.2.39', platforms: { 'windows-x86_64': windows } }, /版本是 0\.2\.39/],
  ['版號不是三段數字', { version: 'next', platforms: { 'windows-x86_64': windows } }, /版本是 next/],
  ['已有 Linux 項', { version: V, platforms: { 'windows-x86_64': windows, 'linux-x86_64': windows } }, /不覆蓋/],
  ['不是合法的 JSON', null, /不是合法的 JSON/],
]) {
  test(`#4139 不是「電腦版還沒寫到」：${name} → 立刻失敗、不等`, async () => {
    const { opts } = fixture(latest ? { latest } : {})
    if (!latest) fs.writeFileSync(opts.latest, '{')
    const gh = fakeGh(PUBLIC)
    let waits = 0
    await assert.rejects(run(opts, { gh, fetchFn: fakeFetch, sleep: async () => { waits++ }, refresh: () => {} }), want)
    assert.deepEqual([waits, gh.uploads()], [0, 0])
  })
}

test('#4139 linux-publish 的 job 時限容得下等滿上限再加原本的 20 分鐘', () => {
  const file = '.github/workflows/asn-release-linux.yml'
  const yml = fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const minutes = Number(loadWorkflow(yml, file).wf.jobs['linux-publish']['timeout-minutes'])
  assert.ok(minutes >= WAIT_LIMIT * WAIT_INTERVAL_MS / 60000 + 20, `timeout-minutes 只有 ${minutes}`)
})

test('token 不進 log：realGit 只對 base64 值印 ::add-mask::，錯誤訊息抹掉 token', () => {
  const lines = []
  const git = realGit({ token: 'ghs_SECRET123', out: s => lines.push(s) })
  assert.equal(lines.length, 1)
  assert.equal(lines[0], `::add-mask::${Buffer.from('x-access-token:ghs_SECRET123').toString('base64')}`)
  assert.ok(!lines.join('\n').includes('ghs_SECRET123'))
  assert.throws(() => git(['--no-such-option-ghs_SECRET123']), err => !err.message.includes('ghs_SECRET123'))
})
