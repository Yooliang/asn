import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../helpers/tmp-dir.mjs'
import { kindOf } from '../../../ci/scope.mjs'
import { FAKE_KEY } from '../fake-relay.mjs'
import { maskSecrets } from '../smoke/shots/shot.mjs'

const TEST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const mod = rel => JSON.stringify(new URL(`../${rel}`, import.meta.url).href)

function runIn(root, code, extra = {}) {
  const env = { ...process.env, TMPDIR: root, TEMP: root, TMP: root, ...extra }
  delete env.NODE_TEST_CONTEXT
  if (!('ASN_E2E_KEEP' in extra)) delete env.ASN_E2E_KEEP
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 60_000 })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  return JSON.parse(r.stdout.trim().split('\n').at(-1))
}

test('#5149 截圖輸出資料夾：沒設 ASN_E2E_KEEP 時程序結束就刪', () => {
  const root = tmpDir('asn-5149-')
  const got = runIn(root, `
    import fs from 'node:fs'
    import path from 'node:path'
    import { e2eTmpDir } from ${mod('smoke/shots/shot.mjs')}
    const dir = e2eTmpDir('asn-e2e-x-')
    fs.writeFileSync(path.join(dir, 'a.png'), 'x')
    console.log(JSON.stringify({ dir, had: fs.existsSync(path.join(dir, 'a.png')) }))
  `)
  assert.equal(got.had, true)
  assert.equal(path.dirname(got.dir), root)
  assert.equal(fs.existsSync(got.dir), false, `${got.dir} 沒刪`)
  assert.deepEqual(fs.readdirSync(root), [])
})

test('#5149 截圖輸出資料夾：設了 ASN_E2E_KEEP 就留在那底下給 CI 上傳，不刪', () => {
  const root = tmpDir('asn-5149-')
  const keep = path.join(root, 'keep')
  const got = runIn(root, `
    import { e2eTmpDir } from ${mod('smoke/shots/shot.mjs')}
    console.log(JSON.stringify({ dir: e2eTmpDir('asn-e2e-x-') }))
  `, { ASN_E2E_KEEP: keep })
  assert.equal(path.dirname(got.dir), keep)
  assert.equal(fs.existsSync(got.dir), true, '設了 ASN_E2E_KEEP 的要留著')
  assert.deepEqual(fs.readdirSync(root), ['keep'])
})

test('#5149 runShot 的假家目錄（asn-shot-）：程式結束後、程序結束就刪（用一個立刻結束的程式代替 asn.exe）', () => {
  const root = tmpDir('asn-5149-')
  const out = path.join(root, 'out')
  const got = runIn(root, `
    import fs from 'node:fs'
    import { runShot } from ${mod('smoke/shots/shot.mjs')}
    const r = await runShot(${JSON.stringify(out)}, process.execPath, { timeoutMs: 30_000 })
    console.log(JSON.stringify({ tmp: r.tmp, had: fs.existsSync(r.home) }))
  `)
  assert.equal(got.had, true, '跑的時候假家目錄要在')
  assert.match(path.basename(got.tmp), /^asn-shot-/)
  assert.equal(fs.existsSync(got.tmp), false, `${got.tmp} 沒刪`)
  assert.deepEqual(fs.readdirSync(root), ['out'])
})

test('#5149 選檔用的測試檔資料夾：程序結束就刪', () => {
  const root = tmpDir('asn-5149-')
  const got = runIn(root, `
    import fs from 'node:fs'
    import { makeSmokeFiles } from ${mod('smoke/smoke-input.mjs')}
    const dir = makeSmokeFiles('asn-smoke-files-')
    console.log(JSON.stringify({ dir, files: fs.readdirSync(dir).sort() }))
  `)
  assert.deepEqual(got.files, ['bad.png', 'ok1.png', 'ok2.png'])
  assert.equal(fs.existsSync(got.dir), false, `${got.dir} 沒刪`)
  assert.deepEqual(fs.readdirSync(root), [])
})

test('#5149 要執行檔才跑的那幾支不再自己在系統暫存開資料夾', () => {
  const files = ['smoke/shots/shot.mjs', 'smoke/lib/mem.mjs', 'smoke/smoke-input.mjs', 'ui/login-e2e-bind.test.mjs', 'tools/login-e2e-screen.test.mjs', 'ui/launch-cwd.test.mjs', 'tools/partner-launch-notice-shot.test.mjs']
  const bad = files.filter(f => /\btmpdir\(\)|process\.env\.(TMPDIR|TEMP|TMP)\b/.test(fs.readFileSync(path.join(TEST, f), 'utf8')))
  assert.deepEqual(bad, [], '改用 tmpDir（不留）或 e2eTmpDir（設了 ASN_E2E_KEEP 才留）')
})

test('#5149 暫存資料夾刪不掉（Windows 上執行檔還鎖著）：寫一行原文，測試照樣綠', () => {
  const root = tmpDir('asn-5149-')
  const env = { ...process.env, TMPDIR: root, TEMP: root, TMP: root }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import { tmpDir } from ${JSON.stringify(new URL('../helpers/tmp-dir.mjs', import.meta.url).href)}
    const dir = tmpDir('asn-busy-')
    fs.rmSync = () => { throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }) }
    console.log(dir)
  `], { encoding: 'utf8', env, timeout: 60_000 })
  const dir = r.stdout.trim()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stderr, /刪不掉/)
  assert.ok(r.stderr.includes(dir) && r.stderr.includes('EBUSY'), r.stderr)
  assert.equal(fs.existsSync(dir), true)
})

test('#5149 子行程輸出寫檔或印出前遮掉金鑰', () => {
  assert.equal(maskSecrets(`key=${FAKE_KEY}\n又一次 ${FAKE_KEY}`).includes(FAKE_KEY), false)
  assert.equal(maskSecrets(`a ${FAKE_KEY} b`), 'a *** b')
  assert.equal(maskSecrets('x secret-2 y', ['secret-2', '']), 'x *** y')
  assert.equal(maskSecrets(undefined), '')
})

test('#5149 截圖工具會匯入 tmp-dir.mjs，改它要跑全套畫面檢查', () => {
  assert.equal(kindOf('app/test/helpers/tmp-dir.mjs'), 'all')
  assert.equal(kindOf('app/test/helpers/pr-base.mjs'), 'none')
})

test('#5164 hooks-probe 的輸出資料夾：沒設 ASN_E2E_KEEP 時程序結束就刪', () => {
  const root = tmpDir('asn-5164-')
  const got = runIn(root, `
    import fs from 'node:fs'
    import path from 'node:path'
    import { probe } from ${JSON.stringify(new URL('../../../build/hooks-probe.mjs', import.meta.url).href)}
    import { e2eTmpDir } from ${mod('smoke/shots/shot.mjs')}
    let out = ''
    const fakeShot = async dir => { out = dir; fs.writeFileSync(path.join(dir, 'a.png'), 'x'); return { code: 0, relay: { reqs: [{ action: 'node_claim' }] }, files: ['a.png'], log: '' } }
    const r = await probe('hooks.exe', 'claim', fakeShot, e2eTmpDir)
    console.log(JSON.stringify({ out, ok: r.ok, had: fs.existsSync(path.join(out, 'a.png')) }))
  `)
  assert.equal(got.ok, true)
  assert.equal(got.had, true)
  assert.equal(path.dirname(got.out), root)
  assert.match(path.basename(got.out), /^asn-probe-claim-/)
  assert.equal(fs.existsSync(got.out), false, `${got.out} 沒刪`)
  assert.deepEqual(fs.readdirSync(root), [])
})

test('#5164 hooks-probe 的輸出資料夾：設了 ASN_E2E_KEEP 就留在那底下，不刪', () => {
  const root = tmpDir('asn-5164-')
  const keep = path.join(root, 'keep')
  const got = runIn(root, `
    import { probe } from ${JSON.stringify(new URL('../../../build/hooks-probe.mjs', import.meta.url).href)}
    import { e2eTmpDir } from ${mod('smoke/shots/shot.mjs')}
    let out = ''
    const fakeShot = async dir => { out = dir; return { code: 0, relay: { reqs: [] }, files: ['a.png'], log: '' } }
    await probe('asn.exe', 'noclaim', fakeShot, e2eTmpDir)
    console.log(JSON.stringify({ out }))
  `, { ASN_E2E_KEEP: keep })
  assert.equal(path.dirname(got.out), keep)
  assert.match(path.basename(got.out), /^asn-probe-noclaim-/)
  assert.equal(fs.existsSync(got.out), true, '設了 ASN_E2E_KEEP 的要留著')
})

test('#5164 選檔測試檔只剩 tmpDir 一條刪除路：makeBrowserSession 不再收 files，收尾不再吞錯刪檔', () => {
  const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
  const cdp = read('../smoke/lib/cdp-lib.mjs')
  assert.equal(/\bfiles\b/.test(cdp), false, 'cdp-lib 不該再有 files 參數或刪除段')
  for (const rel of ['../smoke/smoke-ui.mjs', '../smoke/shots/ui-shots.mjs', '../../../site_demo/check.mjs']) {
    assert.equal(/makeBrowserSession\(\{[^}]*\bfiles\b/.test(read(rel)), false, `${rel} 不該再傳 files`)
  }
})

test('#5164 build 腳本不再自己在系統暫存開資料夾', () => {
  for (const rel of ['../../../build/hooks-probe.mjs', '../../../build/linux-desktop-check.mjs']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.equal(/\btmpdir\(\)|process\.env\.(TMPDIR|TEMP|TMP)\b/.test(src), false, `${rel} 改用 tmpDir 或 e2eTmpDir`)
  }
})

test('#8096 測試檔不寫死 /opt 底下的路徑：那裡不一定寫得進去，截圖放 e2eTmpDir，要留就設 ASN_E2E_KEEP', () => {
  const files = fs.readdirSync(TEST, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => f.endsWith('.test.mjs'))
  assert.ok(files.length > 500, `只找到 ${files.length} 個測試檔，掃描可能失效`)
  assert.deepEqual(files.filter(f => /['"`]\/opt\//.test(fs.readFileSync(path.join(TEST, f), 'utf8'))), [])
})
