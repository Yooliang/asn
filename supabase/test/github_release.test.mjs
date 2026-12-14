// 發一版安裝檔到 GitHub Release（release/github_release.mjs，#1585）。全部用假的 gh 與 fetch，不連網、不動 GitHub。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { REPO, download, githubUrl, githubUrlForSite, installerFiles, publishRelease, realGhDownload, realGhDownloadArtifact, realGhUpload, uploadTimeoutMs, sha256 } from '../../release/github_release.mjs'

const V = '0.2.26'
const T = 'b'.repeat(40)
const EXE = Buffer.from('fake installer'), SIG = Buffer.from('fake sig')
const [EXE_NAME, SIG_NAME] = installerFiles(V)

function localFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-ghrel-'))
  fs.writeFileSync(path.join(dir, EXE_NAME), EXE)
  fs.writeFileSync(path.join(dir, SIG_NAME), SIG)
  return [{ name: EXE_NAME, file: path.join(dir, EXE_NAME) }, { name: SIG_NAME, file: path.join(dir, SIG_NAME) }]
}
// 假的 GitHub：rel＝{ draft, assets: { 檔名: Buffer } }；記下 gh 呼叫；公開後才能匿名下載
function fakeGitHub(rel = null, { publicOverride } = {}) {
  const calls = []
  const state = { rel }
  const gh = args => {
    calls.push(args)
    const [, sub, tag] = args
    if (sub === 'view') {
      if (!state.rel) throw new Error('release not found')
      return JSON.stringify({ tagName: tag, isDraft: state.rel.draft, assets: Object.entries(state.rel.assets).map(([name, b]) => ({ name, size: b.length })) })
    }
    if (sub === 'create') { assert.ok(args.includes('--draft')); state.rel = { draft: true, assets: {} }; return '' }
    if (sub === 'upload') { const f = args[3]; state.rel.assets[path.basename(f)] = fs.readFileSync(f); return '' }
    if (sub === 'edit') { if (args.includes('--draft=false')) state.rel.draft = false; if (args.includes('--draft=true')) state.rel.draft = true; return '' }
    throw new Error(`沒想到的指令：${args.join(' ')}`)
  }
  const ghDownload = (version, name, dir) => { calls.push(['download', name]); fs.writeFileSync(path.join(dir, name), state.rel.assets[name]) }
  const fetchFn = async url => {
    const name = decodeURIComponent(url.split('/').pop())
    const buf = publicOverride?.[name] ?? (state.rel && !state.rel.draft ? state.rel.assets[name] : undefined)
    if (!buf) return { ok: false, status: 404 }
    return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) }
  }
  return { gh, ghDownload, fetchFn, calls, state }
}
const run = (g, extra = {}) => publishRelease({ version: V, files: localFiles(), notes: '- 新功能', target: T, gh: g.gh, ghDownload: g.ghDownload, fetchFn: g.fetchFn, ...extra })

test('順序：建草稿（指向 commit）→ 上傳兩個檔 → 登入下載比對 → 轉正式並設 Latest → 匿名下載比對', async () => {
  const g = fakeGitHub()
  const r = await run(g)
  assert.deepEqual(r, { created: true, published: true })
  const steps = g.calls.map(c => (c[0] === 'download' ? `download ${c[1]}` : `${c[1]}${c[1] === 'edit' ? ' ' + c.filter(x => x.startsWith('--')).join(' ') : ''}`))
  assert.deepEqual(steps, ['view', 'create', 'upload', 'upload', `download ${EXE_NAME}`, `download ${SIG_NAME}`, 'edit --repo --draft=false --latest'])
  const create = g.calls.find(c => c[1] === 'create')
  assert.deepEqual(create.slice(0, 8), ['release', 'create', 'v0.2.26', '--repo', REPO, '--draft', '--target', T])
  assert.equal(g.state.rel.draft, false)
})

test('公開後匿名下載不對：退回草稿並報錯（latest.json 還沒部署，使用者不受影響）', async () => {
  const g = fakeGitHub(null, { publicOverride: { [EXE_NAME]: Buffer.from('cdn served something else') } })
  await assert.rejects(run(g), /匿名下載 ASN_0\.2\.26_x64-setup\.exe 不對.*已退回草稿/)
  assert.equal(g.state.rel.draft, true)
})

test('匿名下載不對、退回草稿也失敗：兩個錯都報出來，原本的不被蓋掉', async () => {
  const g = fakeGitHub(null, { publicOverride: { [EXE_NAME]: Buffer.from('cdn served something else') } })
  const inner = g.gh
  g.gh = args => { if (args[1] === 'edit' && args.includes('--draft=true')) throw new Error('HTTP 502'); return inner(args) }
  await assert.rejects(run(g), e => /匿名下載 ASN_0\.2\.26_x64-setup\.exe 不對/.test(e.message) && /退回草稿也失敗（HTTP 502）/.test(e.message) && /請人工退回草稿/.test(e.message))
  assert.equal(g.state.rel.draft, false)
})

test('草稿登入下載回來不一樣：不轉正式', async () => {
  const g = fakeGitHub()
  g.ghDownload = (version, name, dir) => fs.writeFileSync(path.join(dir, name), 'corrupted')
  await assert.rejects(run(g), /下載回來的 sha256 跟本機的不一樣：不轉正式/)
  assert.equal(g.state.rel.draft, true)
  assert.ok(!g.calls.some(c => c[1] === 'edit'))
})

test('草稿已經有一部分：缺的才傳；同名但大小不同就停，不覆蓋', async () => {
  const g = fakeGitHub({ draft: true, assets: { [EXE_NAME]: EXE } })
  await run(g)
  assert.equal(g.calls.filter(c => c[1] === 'upload').length, 1)
  const h = fakeGitHub({ draft: true, assets: { [EXE_NAME]: Buffer.from('other size!!!!!!!!!!') } })
  await assert.rejects(run(h), /不覆蓋/)
})

test('已經是正式版、檔案一致：什麼都不做（可以重跑）；缺檔或內容不同：不動正式版、報錯', async () => {
  const g = fakeGitHub({ draft: false, assets: { [EXE_NAME]: EXE, [SIG_NAME]: SIG } })
  assert.deepEqual(await run(g), { created: false, published: false })
  assert.deepEqual(g.calls.map(c => c[1]), ['view'])
  await assert.rejects(run(fakeGitHub({ draft: false, assets: { [EXE_NAME]: EXE } })), /不在上面/)
  const sameSize = Buffer.from('fake installeX')
  await assert.rejects(run(fakeGitHub({ draft: false, assets: { [EXE_NAME]: sameSize, [SIG_NAME]: SIG } })), /內容跟這次的不一樣/)
})

test('版本號與 commit 格式不對：一開始就擋', async () => {
  await assert.rejects(publishRelease({ version: 'v0.2.26', files: [], target: T, gh: () => '' }), /版本號格式/)
  await assert.rejects(publishRelease({ version: V, files: [], target: 'abc', gh: () => '' }), /40 位/)
})

test('官網路徑 → GitHub 網址：三種安裝檔都轉得到，其他（清單、別的資料夾、別站）回 null', () => {
  const site = 'https://asnmessenger.web.app/update/'
  assert.equal(githubUrlForSite(`${site}ASN_0.2.26_x64-setup.exe`), githubUrl('0.2.26', 'ASN_0.2.26_x64-setup.exe'))
  assert.equal(githubUrlForSite(`${site}ASN_0.2.26_x64-setup.exe.sig`), 'https://github.com/Yooliang/asn/releases/download/v0.2.26/ASN_0.2.26_x64-setup.exe.sig')
  assert.equal(githubUrlForSite(`${site}ASN_0.1.104_android.apk`), 'https://github.com/Yooliang/asn/releases/download/v0.1.104/ASN_0.1.104_android.apk')
  for (const u of [`${site}latest.json`, 'https://asnmessenger.web.app/download/asn-windows.zip', 'https://example.com/update/ASN_0.2.26_x64-setup.exe', `${site}ASN_0.2_x64-setup.exe`]) assert.equal(githubUrlForSite(u), null, u)
  assert.equal(sha256(Buffer.from('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})

test('發版腳本：安裝檔與 .sig 不再寫進官網目錄，放 target/release-publish；latest.json 照舊寫官網；印出 github_release.mjs 這一步', () => {
  const rel = fs.readFileSync(new URL('../../release/release.mjs', import.meta.url), 'utf8')
  assert.match(rel, /path\.join\(root, 'src-tauri', 'target', 'release-publish'\)/)
  assert.match(rel, /const latestDir = opts\.dryRun \? out : siteUpdate/)
  assert.match(rel, /fs\.copyFileSync\(exe, path\.join\(out, name\)\)/)
  assert.doesNotMatch(rel, /copyFileSync\([^)]*siteUpdate/)
  assert.match(rel, /release\/github_release\.mjs --version/)
})

const hangUntilAbort = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))

test('下載卡住（連標頭都沒回）：連續沒收到資料就逾時中止，log 寫一行，不無限等下去', async () => {
  const logs = []
  const t0 = Date.now()
  await assert.rejects(download((url, opt) => hangUntilAbort(opt.signal), 'https://example.com/x.exe', { idleTimeoutMs: 50, log: m => logs.push(m) }), /下載逾時中止（連續 0 秒沒有收到資料）/)
  assert.ok(Date.now() - t0 < 5000, '要在時限附近退出，不是卡住')
  assert.deepEqual(logs.length, 1)
  assert.match(logs[0], /下載逾時中止/)
})

test('下載到一半卡住：已收到一部分、之後連續沒資料，一樣逾時中止', async () => {
  const fetchFn = async (url, opt) => ({
    ok: true,
    status: 200,
    body: (async function* () { yield Buffer.from('part'); await hangUntilAbort(opt.signal) })(),
  })
  await assert.rejects(download(fetchFn, 'https://example.com/x.exe', { idleTimeoutMs: 50 }), /下載逾時中止/)
})

test('慢慢下但一直有資料：總時長超過時限也下得完，時限算的是連續沒資料、不是總時長', async () => {
  const fetchFn = async () => ({
    ok: true,
    status: 200,
    body: (async function* () {
      for (const c of ['a', 'b', 'c', 'd']) { await new Promise(r => setTimeout(r, 30)); yield Buffer.from(c) }
    })(),
  })
  const buf = await download(fetchFn, 'https://example.com/x.exe', { idleTimeoutMs: 80 })
  assert.equal(buf.toString(), 'abcd')
})

test('公開後匿名下載卡住逾時：照既有失敗流程退回草稿，錯誤與 log 都寫明逾時', async () => {
  const g = fakeGitHub()
  const logs = []
  g.fetchFn = (url, opt) => hangUntilAbort(opt.signal)
  await assert.rejects(run(g, { downloadIdleTimeoutMs: 50, log: m => logs.push(m) }), /匿名下載 ASN_0\.2\.26_x64-setup\.exe 不對（下載逾時中止.*已退回草稿/)
  assert.equal(g.state.rel.draft, true)
  assert.ok(logs.some(m => /下載逾時中止/.test(m)))
})

const fakeGhChild = () => {
  const child = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout = new EventEmitter()
  child.killed = false
  child.kill = () => { child.killed = true }
  return child
}

test('草稿階段 gh 下載卡住：連續沒收到資料就逾時中止、殺掉程序、log 寫一行，不轉正式', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-ghdl-'))
  const child = fakeGhChild()
  const logs = []
  await assert.rejects(realGhDownload(V, EXE_NAME, dir, { idleTimeoutMs: 50, log: m => logs.push(m), spawnFn: () => child }), /下載逾時中止（草稿 v0\.2\.26 .*連續 0 秒沒有收到資料）：不轉正式/)
  assert.equal(child.killed, true)
  assert.equal(logs.length, 1)
})

test('草稿階段 gh 下載慢慢下但檔案一直長大：總時長超過時限也下得完', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-ghdl-'))
  const child = fakeGhChild()
  const spawnFn = (bin, args) => {
    assert.equal(bin, 'gh')
    assert.deepEqual(args.slice(0, 3), ['release', 'download', `v${V}`])
    let n = 0
    const iv = setInterval(() => {
      fs.appendFileSync(path.join(dir, EXE_NAME), 'x')
      if (++n === 6) { clearInterval(iv); child.emit('close', 0) }
    }, 250)
    return child
  }
  await realGhDownload(V, EXE_NAME, dir, { idleTimeoutMs: 400, spawnFn })
  assert.equal(fs.readFileSync(path.join(dir, EXE_NAME), 'utf8'), 'xxxxxx')
})

test('草稿階段 gh 下載失敗：錯誤帶 gh 印的訊息', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-ghdl-'))
  const child = fakeGhChild()
  const spawnFn = () => { setTimeout(() => { child.stderr.emit('data', 'not found\n'); child.emit('close', 1) }, 10); return child }
  await assert.rejects(realGhDownload(V, EXE_NAME, dir, { idleTimeoutMs: 5000, spawnFn }), /not found/)
})

test('下載 CI 產物卡住：連續沒收到資料就逾時中止、殺掉程序、log 寫一行、不留半成品檔', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-ghart-'))
  const dest = path.join(dir, 'a.zip')
  const child = fakeGhChild()
  const logs = []
  await assert.rejects(realGhDownloadArtifact(123, dest, { idleTimeoutMs: 50, log: m => logs.push(m), spawnFn: () => child }), /下載逾時中止（CI 產物 123 連續 0 秒沒有收到資料）：明確失敗/)
  assert.equal(child.killed, true)
  assert.equal(logs.length, 1)
  assert.equal(fs.existsSync(dest), false)
})

test('下載 CI 產物慢慢下但一直有資料：總時長超過時限也下得完，內容完整寫入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-ghart-'))
  const dest = path.join(dir, 'a.zip')
  const child = fakeGhChild()
  const spawnFn = (bin, args) => {
    assert.equal(bin, 'gh')
    assert.deepEqual(args, ['api', `repos/${REPO}/actions/artifacts/123/zip`])
    let n = 0
    const iv = setInterval(() => {
      child.stdout.emit('data', Buffer.from('x'))
      if (++n === 6) { clearInterval(iv); child.emit('close', 0) }
    }, 40)
    return child
  }
  await realGhDownloadArtifact(123, dest, { idleTimeoutMs: 100, spawnFn })
  assert.equal(fs.readFileSync(dest, 'utf8'), 'xxxxxx')
})

test('上傳安裝檔卡住：整體時限到就逾時中止、殺掉程序、log 寫一行', async () => {
  const child = fakeGhChild()
  const logs = []
  await assert.rejects(realGhUpload(`v${V}`, `/tmp/${EXE_NAME}`, { timeoutMs: 50, log: m => logs.push(m), spawnFn: () => child }), /上傳逾時中止（ASN_0\.2\.26_x64-setup\.exe 在 0 秒內沒傳完）：明確失敗/)
  assert.equal(child.killed, true)
  assert.equal(logs.length, 1)
})

test('上傳慢慢傳但在整體時限內傳完：不誤殺；時限依檔案大小推估、越大給越久', async () => {
  const child = fakeGhChild()
  const spawnFn = (bin, args) => {
    assert.equal(bin, 'gh')
    assert.deepEqual(args.slice(0, 3), ['release', 'upload', `v${V}`])
    setTimeout(() => child.emit('close', 0), 120)
    return child
  }
  await realGhUpload(`v${V}`, `/tmp/${EXE_NAME}`, { timeoutMs: 400, spawnFn })
  assert.equal(child.killed, false)
  assert.ok(uploadTimeoutMs(0) >= 60000)
  assert.ok(uploadTimeoutMs(50 * 1024 * 1024) > uploadTimeoutMs(1024))
})

test('發版上傳逾時：明確失敗、不轉正式', async () => {
  const g = fakeGitHub()
  const ghUpload = async () => { throw new Error('上傳逾時中止（安裝檔在 120 秒內沒傳完）：明確失敗，不繼續發版') }
  await assert.rejects(run(g, { ghUpload }), /上傳逾時中止/)
  assert.equal(g.state.rel.draft, true)
  assert.equal(g.calls.some(c => c[1] === 'edit'), false)
})
