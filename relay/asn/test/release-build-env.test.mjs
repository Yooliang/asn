// #2479 清債：三支發版腳本各抄一份的「開子行程」（makeRun）與兩支安卓腳本各抄一份的「建置環境」（androidBuildEnv）收進 lib。
// 這裡釘住兩個函式的行為，免得腳本改成呼叫它們之後沒人知道失敗訊息、環境變數有沒有變。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeNodeRun, makeRun } from '../scripts/release-lib.mjs'
import { androidBuildEnv } from '../scripts/release-android-lib.mjs'

const node = process.execPath
const quiet = { stdio: 'ignore' }

test('makeRun：結束碼 0 不呼叫 fail；不是 0 就呼叫，訊息寫命令檔名與結束碼', () => {
  const failed = []
  const run = makeRun({ root: process.cwd(), env: process.env, fail: m => failed.push(m) })
  run(node, ['-e', ''], quiet)
  assert.deepEqual(failed, [])
  run(node, ['-e', 'process.exit(3)'], quiet)
  assert.deepEqual(failed, [`${path.basename(node)} 失敗（結束碼 3）`])
})

test('makeRun：label 決定失敗訊息裡寫的名字（release.mjs 的命令都是 node，改寫腳本檔名）；第三個參數可蓋掉 spawn 選項', () => {
  const failed = []
  const run = makeRun({ root: process.cwd(), env: process.env, fail: m => failed.push(m), label: (cmd, args) => path.basename(args[1] ?? cmd) })
  run(node, ['-e', 'process.exit(4)'], quiet)
  assert.deepEqual(failed, ['process.exit(4) 失敗（結束碼 4）'])
  failed.length = 0
  // extra 的 env 蓋過 makeRun 帶的 env：子行程看得到 RELEASE_TEST_FLAG 才會以 0 結束
  run(node, ['-e', 'process.exit(process.env.RELEASE_TEST_FLAG === "1" ? 0 : 5)'], { ...quiet, env: { ...process.env, RELEASE_TEST_FLAG: '1' } })
  assert.deepEqual(failed, [])
})

test('makeNodeRun：命令都是 node 跑腳本，失敗訊息寫腳本檔名（與 makeRun 加 label 的寫法一樣）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-run-'))
  try {
    const script = path.join(dir, 'boom.mjs')
    fs.writeFileSync(script, 'process.exit(6)')
    const failed = []
    makeNodeRun({ root: dir, env: process.env, fail: m => failed.push(m) })(node, [script], quiet)
    assert.deepEqual(failed, ['boom.mjs 失敗（結束碼 6）'])
    failed.length = 0
    makeNodeRun({ root: dir, env: process.env, fail: m => failed.push(m) })(node, ['-e', ''], quiet)
    assert.deepEqual(failed, [], '結束碼 0 不呼叫 fail')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// 暫時換掉 process.env 的幾個鍵再還原（androidBuildEnv 直接讀 process.env）
const withEnv = (patch, fn) => {
  const saved = Object.fromEntries(Object.keys(patch).map(k => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  try { return fn() } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
}

test('androidBuildEnv：SDK 位置、NDK_HOME 取 ndk 資料夾排序最後一個、一律 ASN_SHIPPING_BUILD=1', () => {
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-sdk-'))
  try {
    fs.mkdirSync(path.join(sdk, 'ndk', '25.0.0'), { recursive: true })
    fs.mkdirSync(path.join(sdk, 'ndk', '26.1.0'), { recursive: true })
    const failed = []
    const { sdk: got, env } = withEnv({ ANDROID_HOME: sdk, JAVA_HOME: 'J', NDK_HOME: undefined, ASN_SHIPPING_BUILD: '0' }, () => androidBuildEnv({ fail: m => failed.push(m) }))
    assert.deepEqual(failed, [])
    assert.equal(got, sdk)
    assert.equal(env.ANDROID_HOME, sdk); assert.equal(env.ANDROID_SDK_ROOT, sdk)
    assert.equal(env.NDK_HOME, path.join(sdk, 'ndk', '26.1.0'))
    assert.equal(env.ASN_SHIPPING_BUILD, '1', '不管繼承來的值是什麼，出貨建置一律設 1')
    // 已經有 NDK_HOME 就不覆蓋
    const keep = withEnv({ ANDROID_HOME: sdk, JAVA_HOME: 'J', NDK_HOME: 'X' }, () => androidBuildEnv({ fail: () => {} }))
    assert.equal(keep.env.NDK_HOME, 'X')
  } finally { fs.rmSync(sdk, { recursive: true, force: true }) }
})

test('androidBuildEnv：自行安裝版帶 ORG_GRADLE_PROJECT_asnDist=sideload；Play 版連繼承來的也拿掉', () => {
  const patch = { ANDROID_HOME: os.tmpdir(), JAVA_HOME: 'J', ORG_GRADLE_PROJECT_asnDist: 'inherited' }
  const side = withEnv(patch, () => androidBuildEnv({ fail: () => {}, sideload: true }))
  assert.equal(side.env.ORG_GRADLE_PROJECT_asnDist, 'sideload')
  const play = withEnv(patch, () => androidBuildEnv({ fail: () => {} }))
  assert.equal('ORG_GRADLE_PROJECT_asnDist' in play.env, false, 'Play 版外殼不帶安裝權限與安裝程式碼')
})

test('androidBuildEnv：沒設 JAVA_HOME 就呼叫 fail（訊息固定）', () => {
  const failed = []
  withEnv({ ANDROID_HOME: os.tmpdir(), JAVA_HOME: undefined }, () => androidBuildEnv({ fail: m => failed.push(m) }))
  assert.deepEqual(failed, ['沒有設 JAVA_HOME（Android Studio 的 jbr 資料夾）'])
})
