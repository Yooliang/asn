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
