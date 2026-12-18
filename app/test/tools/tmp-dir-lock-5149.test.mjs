import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { REMOVE_WAIT_MS, removeDirs, tmpDir } from '../helpers/tmp-dir.mjs'

const helper = new URL('../helpers/tmp-dir.mjs', import.meta.url).href

function shotHome() {
  const dir = tmpDir('asn-shot-')
  const cache = path.join(dir, 'home', 'AppData', 'Local', 'Microsoft', 'Windows', 'INetCache')
  const cookies = path.join(dir, 'home', 'AppData', 'Local', 'Microsoft', 'Windows', 'INetCookies')
  for (const d of [cache, cookies]) {
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'container.dat'), '')
  }
  return { dir, cache }
}

function lockedUntil(releaseAt, cache, code = 'ENOTEMPTY') {
  let t = 0
  const calls = []
  const deps = {
    now: () => t,
    sleep: ms => { t += ms },
    rm: (dir, opts) => {
      calls.push(t)
      if (t < releaseAt) {
        throw Object.assign(new Error(`${code}: directory not empty, rmdir '${cache}'`), { code })
      }
      fs.rmSync(dir, opts)
    },
  }
  return { deps, calls, elapsed: () => t }
}

test('#5149 執行檔結束後 Windows 網路快取還鎖著，過三秒才放手：等到放手再刪，不留資料夾也不記錯', () => {
  const { dir, cache } = shotHome()
  const lock = lockedUntil(3000, cache)
  const failed = removeDirs([dir], lock.deps)
  assert.deepEqual([...failed.keys()], [])
  assert.equal(fs.existsSync(dir), false)
})

test('#5149 一直鎖著：等滿時限才放棄，回原本的錯誤讓收尾記一行，不丟例外', () => {
  const { dir, cache } = shotHome()
  const lock = lockedUntil(Infinity, cache)
  const failed = removeDirs([dir], lock.deps)
  assert.equal(failed.get(dir)?.code, 'ENOTEMPTY')
  assert.match(failed.get(dir).message, /INetCache/)
  assert.equal(lock.elapsed(), REMOVE_WAIT_MS)
  assert.equal(fs.existsSync(dir), true)
})

test('#5149 同一次收尾留下三個資料夾都鎖著：三個共用一段等待，不是一個等一段', () => {
  const homes = [shotHome(), shotHome(), shotHome()]
  const lock = lockedUntil(Infinity, homes[0].cache)
  const failed = removeDirs(homes.map(h => h.dir), lock.deps)
  assert.equal(failed.size, 3)
  assert.equal(lock.elapsed(), REMOVE_WAIT_MS)
})

test('#5149 不是鎖檔的錯誤（EACCES 讀寫被拒）不等，試一次就回', () => {
  const { dir, cache } = shotHome()
  const lock = lockedUntil(Infinity, cache, 'EACCES')
  const failed = removeDirs([dir], lock.deps)
  assert.equal(failed.get(dir)?.code, 'EACCES')
  assert.equal(lock.calls.length, 1)
  assert.equal(lock.elapsed(), 0)
})

test('#5149 沒鎖的照常一次刪掉，不等', () => {
  const { dir, cache } = shotHome()
  const lock = lockedUntil(0, cache)
  assert.equal(removeDirs([dir], lock.deps).size, 0)
  assert.equal(lock.calls.length, 1)
  assert.equal(fs.existsSync(dir), false)
})

test('#5149 測試程序結束的收尾：家目錄裡的網路快取鎖了一秒半才放手，照樣刪掉、不寫刪不掉', () => {
  const tmp = tmpDir('asn-5149-')
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import path from 'node:path'
    import { tmpDir } from ${JSON.stringify(helper)}
    const dir = tmpDir('asn-shot-')
    const cache = path.join(dir, 'home', 'AppData', 'Local', 'Microsoft', 'Windows', 'INetCache')
    fs.mkdirSync(cache, { recursive: true })
    fs.writeFileSync(path.join(cache, 'container.dat'), '')
    const real = fs.rmSync
    let free = 0
    fs.rmSync = (p, o) => {
      free ||= performance.now() + 1500
      if (performance.now() < free) throw Object.assign(new Error("ENOTEMPTY: directory not empty, rmdir '" + cache + "'"), { code: 'ENOTEMPTY' })
      return real(p, o)
    }
    console.log(dir)
  `], { encoding: 'utf8', env })
  assert.equal(r.status, 0, r.stderr)
  const dir = r.stdout.trim().split('\n').pop()
  assert.equal(path.dirname(dir), tmp)
  assert.equal(fs.existsSync(dir), false, `${dir} 沒有清掉`)
  assert.doesNotMatch(r.stderr, /刪不掉/)
})
