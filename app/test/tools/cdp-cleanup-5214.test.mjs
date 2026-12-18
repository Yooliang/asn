import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const cdp = new URL('../smoke/lib/cdp-lib.mjs', import.meta.url).href

function runCleanup(rmBody) {
  const tmp = tmpDir('asn-5214-')
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import os from 'node:os'
    import path from 'node:path'
    import { installCleanup } from ${JSON.stringify(cdp)}
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-shots-'))
    const cache = path.join(profile, 'Default', 'Cache', 'Cache_Data')
    fs.mkdirSync(cache, { recursive: true })
    fs.writeFileSync(path.join(cache, 'data_0'), '')
    const real = fs.rmSync
    let first = 0
    fs.rmSync = (p, o) => {
      first ||= performance.now()
      const since = performance.now() - first
      ${rmBody}
      return real(p, o)
    }
    installCleanup({ pid: () => 0, profile: () => profile })()
    console.log(profile)
  `], { encoding: 'utf8', env })
  assert.equal(r.status, 0, r.stderr)
  return { profile: r.stdout.trim().split('\n').pop(), stderr: r.stderr, tmp }
}

const fail = code => `throw Object.assign(new Error(${JSON.stringify(code + ': rmdir ')} + cache), { code: ${JSON.stringify(code)} })`

test('#5214 截圖收尾：瀏覽器剛被砍、設定檔還被鎖四秒（比舊的重試久），等到放手照樣刪掉、不寫刪不掉', () => {
  const { profile, stderr, tmp } = runCleanup(`if (since < 4000) ${fail('EBUSY')}`)
  assert.equal(path.dirname(profile), tmp)
  assert.equal(fs.existsSync(profile), false, `${profile} 沒有清掉`)
  assert.doesNotMatch(stderr, /刪不掉/)
})

test('#5214 截圖收尾：設定檔刪不掉時寫一行原文，不再整個吞掉', () => {
  const { profile, stderr } = runCleanup(fail('EACCES'))
  assert.equal(fs.existsSync(profile), true)
  const lines = stderr.split('\n').filter(l => l.includes('刪不掉'))
  assert.equal(lines.length, 1, stderr)
  assert.ok(lines[0].startsWith(`測試開的暫存資料夾刪不掉，留在 ${profile}：EACCES `), lines[0])
})
