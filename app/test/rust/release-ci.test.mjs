// release/release-ci.mjs 的純函式（#1892）：CI 建置入口不接受略過冒煙、tauri 參數固定帶 --locked 與不簽章設定、SHA256SUMS 格式
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { NOSIGN_CONFIG, installerProblem, main, parseCiArgs, sha256SumsText, tauriBuildArgs } from '../../../release/release-ci.mjs'
import * as wz from '../../../build/fetch-wezterm.mjs'
const { wezTermReleaseGuard } = wz

test('parseCiArgs：--skip-smoke 一律拒絕，不認得的旗標拒絕，--out 要有值', () => {
  assert.match(parseCiArgs(['--skip-smoke']).error, /--skip-smoke/)
  assert.match(parseCiArgs(['--out', 'x', '--skip-smoke']).error, /--skip-smoke/)
  assert.match(parseCiArgs(['--dry-run']).error, /不認得/)
  assert.match(parseCiArgs(['--out']).error, /資料夾/)
  assert.deepEqual(parseCiArgs([]), { out: null })
  assert.deepEqual(parseCiArgs(['--out', 'dist']), { out: 'dist' })
})

test('tauriBuildArgs：只出 NSIS、用不簽章設定、Cargo 帶 --locked', () => {
  const a = tauriBuildArgs('tauri.js')
  assert.deepEqual(a.slice(0, 5), ['tauri.js', 'build', '--bundles', 'nsis', '--config'])
  assert.equal(a[5], NOSIGN_CONFIG)
  assert.deepEqual(a.slice(6), ['--', '--locked'])
})

test('不簽章設定檔真的把 createUpdaterArtifacts 關掉（沒有簽章金鑰也能建）', () => {
  const conf = JSON.parse(fs.readFileSync(new URL('../../src-tauri/tauri.nosign.conf.json', import.meta.url), 'utf8'))
  assert.equal(conf.bundle.createUpdaterArtifacts, false)
})

test('sha256SumsText：sha256sum 相容格式、依檔名排序、結尾換行；空輸入是空字串', () => {
  const h1 = 'a'.repeat(64), h2 = 'b'.repeat(64)
  assert.equal(sha256SumsText([{ name: 'z.exe', sha256: h2 }, { name: 'a.exe', sha256: h1 }]), `${h1}  a.exe\n${h2}  z.exe\n`)
  assert.equal(sha256SumsText([]), '')
})

test('installerProblem：不存在與空檔都回訊息，正常回 null', () => {
  assert.match(installerProblem('x.exe', () => { throw new Error('ENOENT') }), /沒產出/)
  assert.match(installerProblem('x.exe', () => ({ size: 0 })), /空的/)
  assert.equal(installerProblem('x.exe', () => ({ size: 5 })), null)
})

test('CI 入口擋 ASN_SKIP_WEZTERM（不管值是什麼）', () => {
  assert.ok(wezTermReleaseGuard({ ASN_SKIP_WEZTERM: '' }))
  assert.equal(wezTermReleaseGuard({}), null)
})

test('release-ci.mjs 不 import release.mjs、不讀簽章金鑰、不寫官網檔', () => {
  const src = fs.readFileSync(new URL('../../../release/release-ci.mjs', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(src, /from\s+['"]\.\/release\.mjs['"]/)
  assert.doesNotMatch(src, /TAURI_SIGNING_PRIVATE_KEY|asn\.key|ASN_UPDATER_KEY/)
  assert.doesNotMatch(src, /latest\.json|index\.html/)
})

// 真的跑 main()：把開子行程、結束、WezTerm 就緒檢查換成記錄用的假的，其餘（參數、環境、順序）走真程式
function runMain(argv, env) {
  const real = { spawn: cp.spawnSync, exit: process.exit, stat: fs.statSync, read: fs.readFileSync, log: console.log, warn: console.warn, err: console.error }
  const src = real.read(new URL('../../../build/fetch-wezterm.mjs', import.meta.url), 'utf8')
  const found = src.match(/const SOURCE_TEXT = `([^`]*)`/)
  assert.ok(found, '前提：fetch-wezterm.mjs 找得到 SOURCE_TEXT')
  const source = found[1].replace(/\r\n/g, '\n').replace(/\$\{(\w+)\}/g, (_, k) => wz[k])
  const calls = []
  let exit = null
  // 不碰真資料夾：安裝檔所在（bundle/nsis）一律當成不存在，輸出資料夾（release-ci*）的寫入類函式換成不動作的假的；其餘路徑走真的
  const guarded = /release-ci|bundle[\\/]nsis/
  const writers = ['rmSync', 'mkdirSync', 'copyFileSync', 'writeFileSync']
  const realWriters = Object.fromEntries(writers.map(n => [n, fs[n]]))
  cp.spawnSync = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0 } }
  syncBuiltinESMExports()
  process.exit = c => { throw new Error(`exit ${c}`) }
  fs.statSync = (p, ...r) => {
    if (/bundle[\\/]nsis/.test(String(p))) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return /resources[\\/]wezterm/.test(String(p)) ? { size: 1 } : real.stat(p, ...r)
  }
  for (const n of writers) fs[n] = (...a) => (a.some(x => guarded.test(String(x))) ? undefined : realWriters[n](...a))
  fs.readFileSync = (p, ...r) => (/resources[\\/]wezterm[\\/]SOURCE\.txt$/.test(String(p)) ? source : real.read(p, ...r))
  console.log = console.warn = console.error = () => {}
  try { main(argv, env) } catch (e) { exit = e.message } finally {
    cp.spawnSync = real.spawn; syncBuiltinESMExports(); process.exit = real.exit
    fs.statSync = real.stat; fs.readFileSync = real.read
    for (const n of writers) fs[n] = realWriters[n]
    console.log = real.log; console.warn = real.warn; console.error = real.err
  }
  return { calls, exit }
}

test('main：冒煙閘一定先跑、正式建置一定套用 shippingEnv；--skip-smoke 與略過 WezTerm 都在開任何子行程前就中止', () => {
  const { calls, exit } = runMain([], { PATH: 'p', KEEP_ME: 'k' })
  assert.match(exit, /exit 1/) // 假的 spawn 不會真的產出安裝檔，走到「沒產出安裝檔」就結束，剛好在正式建置之後
  const iSmoke = calls.findIndex(c => c.args.some(a => /smoke-ui\.mjs$/.test(a)))
  const iTauri = calls.findIndex(c => /tauri\.js$/.test(c.args[0]) && c.args[1] === 'build')
  assert.ok(iSmoke >= 0, '冒煙測試沒有被執行')
  assert.ok(iTauri > iSmoke, '正式建置要排在冒煙測試之後')
  const env = calls[iTauri].opts.env
  assert.equal(env.ASN_SHIPPING_BUILD, '1')
  assert.equal(env.KEEP_ME, 'k')
  assert.deepEqual(runMain(['--skip-smoke'], {}).calls, [])
  assert.deepEqual(runMain([], { ASN_SKIP_WEZTERM: '1' }).calls, [])
})
