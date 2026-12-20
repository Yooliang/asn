import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { run, parseArgs, WAIT_INTERVAL_MS, WAIT_LIMIT } from '../../../release/ci_linux_publish.mjs'
import { StepError } from '../../../release/linux_latest_lib.mjs'
import { loadWorkflow } from '../helpers/workflow-model.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const V = '0.2.38'
const APP = `ASN_${V}_amd64.AppImage`
const DEB = `ASN_${V}_amd64.deb`
const sha = b => crypto.createHash('sha256').update(b).digest('hex')
const BRIDGES = [`asn-bridge_${V}_linux_x86_64`, `asn-bridge_${V}_linux_aarch64`, `asn-cli_${V}_linux_x86_64`, `asn-cli_${V}_linux_aarch64`]
const BUFS = { [APP]: Buffer.from('appimage-bytes'), [DEB]: Buffer.from('deb-bytes'), [`${APP}.sig`]: Buffer.from('sig-text\n') }
for (const n of BRIDGES) { BUFS[n] = Buffer.from(`bytes-of-${n}`); BUFS[`${n}.sig`] = Buffer.from(`sig-of-${n}\n`) }
const sums = (names, bufs = BUFS) => `${names.map(n => `${sha(bufs[n])}  ${n}`).join('\n')}\n`

function fixture({ tamperDeb = false, over = {} } = {}) {
  const d = tmpDir('ci-linux-publish-')
  const w = (rel, data) => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), data) }
  const sg = { ...BUFS, [APP]: over.signedApp ?? BUFS[APP], [`${APP}.sig`]: over.sig ?? BUFS[`${APP}.sig`] }
  const un = { ...BUFS, [APP]: over.unsignedApp ?? BUFS[APP], [DEB]: over.deb ?? BUFS[DEB] }
  w(`signed/${APP}`, sg[APP]); w(`signed/${APP}.sig`, sg[`${APP}.sig`]); w('signed/SHA256SUMS.txt', sums([APP, DEB, ...BRIDGES], sg))
  for (const n of BRIDGES) { w(`signed/${n}`, sg[n]); w(`signed/${n}.sig`, sg[`${n}.sig`]); w(`unsigned/${n}`, un[n]) }
  w(`unsigned/${APP}`, un[APP]); w(`unsigned/${DEB}`, tamperDeb ? 'tampered' : un[DEB]); w('unsigned/SHA256SUMS.txt', sums([APP, DEB, ...BRIDGES], un))
  return { d, opts: { version: V, signedDir: path.join(d, 'signed'), unsignedDir: path.join(d, 'unsigned') } }
}
function fakeGh(release) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'release' && args[1] === 'view') {
      const cur = typeof release === 'function' ? release(calls.filter(a => a[1] === 'view').length) : release
      if (cur instanceof Error) throw cur
      if (!cur) throw new Error('release not found')
      return JSON.stringify(cur)
    }
    if (args[0] === 'release' && args[1] === 'upload') return ''
    throw new Error(`沒預期的 gh 呼叫：${args.join(' ')}`)
  }
  gh.uploads = () => calls.filter(a => a[0] === 'release' && a[1] === 'upload').length
  gh.views = () => calls.filter(a => a[0] === 'release' && a[1] === 'view').length
  return gh
}
const fakeFetch = async url => { const buf = BUFS[decodeURIComponent(url.split('/').pop())]; return { ok: !!buf, status: buf ? 200 : 404, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) } }
const PUBLIC = { tagName: `v${V}`, isDraft: false, assets: [{ name: `ASN_${V}_x64-setup.exe`, size: 1 }] }

test('全綠：附加 deb（取自 unsigned 包）、AppImage、兩個 asn-bridge、兩個 asn-cli 與各自的 .sig 共十一個檔，不產任何官網檔', async () => {
  const { opts } = fixture()
  assert.ok(!fs.existsSync(path.join(opts.signedDir, DEB)), 'signed 包沒有 deb')
  const gh = fakeGh(PUBLIC)
  const r = await run(opts, { gh, fetchFn: fakeFetch })
  assert.equal(gh.uploads(), 11)
  assert.equal(r, undefined)
})

for (const [name, rel, want] of [
  ['Release 不存在', null, /不存在.*請先發電腦版/],
  ['Release 仍是草稿', { ...PUBLIC, isDraft: true }, /草稿.*請先確認電腦版已公開/],
]) {
  test(`電腦版沒發：${name} → 等滿 ${WAIT_LIMIT} 次後丟白話錯誤，沒有任何上傳`, async () => {
    const { opts } = fixture()
    const gh = fakeGh(rel)
    const waits = []
    await assert.rejects(run(opts, { gh, fetchFn: fakeFetch, sleep: async ms => { waits.push(ms) } }), e => e instanceof StepError && want.test(e.message))
    assert.equal(waits.length, WAIT_LIMIT)
    assert.ok(waits.every(ms => ms === WAIT_INTERVAL_MS))
    assert.equal(gh.views(), WAIT_LIMIT + 1)
    assert.equal(gh.uploads(), 0)
  })
}

for (const [name, first] of [['Release 還不存在', null], ['Release 還是草稿', { ...PUBLIC, isDraft: true }]]) {
  test(`#4139 ${name}：每次重查，公開後才附加，等待的間隔與次數照 log`, async () => {
    const { opts } = fixture()
    const gh = fakeGh(n => (n <= 2 ? first : PUBLIC))
    const waits = [], logs = []
    await run(opts, { gh, fetchFn: fakeFetch, sleep: async ms => { waits.push(ms) }, log: m => logs.push(m) })
    assert.deepEqual(waits, [WAIT_INTERVAL_MS, WAIT_INTERVAL_MS])
    assert.equal(gh.uploads(), 11)
    assert.ok(logs.some(m => m.includes(`電腦版還沒發出（Release v${V} 不存在或還是草稿），60 秒後再查（第 2／${WAIT_LIMIT} 次）`)))
  })
}

test('查 Release 狀態本身丟錯：不重試、不等、不上傳', async () => {
  const { opts } = fixture()
  const gh = fakeGh(new Error('HTTP 502'))
  let waits = 0
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch, sleep: async () => { waits++ } }), e => e instanceof StepError && e.message === `讀不到 Release v${V} 的狀態`)
  assert.deepEqual([waits, gh.views(), gh.uploads()], [0, 1, 0])
})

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

test('Release 上已有同名的 asn-bridge 或它的 .sig → 停、不上傳（#2863）', async () => {
  for (const name of BRIDGES.flatMap(n => [n, `${n}.sig`])) {
    const { opts } = fixture()
    const gh = fakeGh({ ...PUBLIC, assets: [{ name, size: 9 }] })
    await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }), e => e.message.includes(`已經有 ${name}：不覆蓋`))
    assert.equal(gh.uploads(), 0, name)
  }
})

test('signed 包缺 .sig → 停、不上傳；參數缺漏與不認得的參數（含已拿掉的 index、latest、out）會報錯', async () => {
  const { opts } = fixture()
  fs.rmSync(path.join(opts.signedDir, `${APP}.sig`))
  const gh = fakeGh(PUBLIC)
  await assert.rejects(run(opts, { gh, fetchFn: fakeFetch }))
  assert.equal(gh.uploads(), 0)
  assert.throws(() => parseArgs(['--version', V]), /要給/)
  assert.throws(() => parseArgs(['--nope', 'x']), /不認得/)
  for (const k of ['--index', '--latest', '--out']) assert.throws(() => parseArgs(['--version', V, '--signed-dir', 'a', '--unsigned-dir', 'b', k, 'x']), /不認得/)
  assert.deepEqual(parseArgs(['--version', V, '--signed-dir', 'a', '--unsigned-dir', 'b']), { version: V, signedDir: 'a', unsignedDir: 'b' })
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

test('#4139 linux-publish 的 job 時限容得下等滿上限再加原本的 20 分鐘', () => {
  const file = '.github/workflows/asn-release-linux.yml'
  const yml = fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const minutes = Number(loadWorkflow(yml, file).wf.jobs['linux-publish']['timeout-minutes'])
  assert.ok(minutes >= WAIT_LIMIT * WAIT_INTERVAL_MS / 60000 + 20, `timeout-minutes 只有 ${minutes}`)
})
