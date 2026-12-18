import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { skip } from '../helpers/install-sh-world.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const helper = name => new URL(`../helpers/${name}`, import.meta.url).href
const INSTALL_TESTS = ['download-site-4262', 'install-sh-skip-win32', 'install-sh-keep-newer-4298', 'install-sh-oom-5082'].map(n => path.join(here, `${n}.test.mjs`))

const freshTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'asn-5131-'))
const left = (dir, prefix) => fs.readdirSync(dir).filter(n => n.startsWith(prefix))

function runIn(tmp, args) {
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  return r.stdout
}

test('#5131 共用暫存資料夾出口：程序結束時把開過的資料夾連內容一起刪掉', () => {
  const tmp = freshTmp()
  try {
    const out = runIn(tmp, ['--input-type=module', '-e', `
      import fs from 'node:fs'
      import path from 'node:path'
      import { tmpDir } from ${JSON.stringify(helper('tmp-dir.mjs'))}
      const a = tmpDir('asn-5131-a-'), b = tmpDir('asn-5131-b-')
      fs.mkdirSync(path.join(a, 'x', 'y'), { recursive: true })
      fs.writeFileSync(path.join(b, 'f'), 'z')
      console.log(JSON.stringify([a, b]))
    `])
    const made = JSON.parse(out.trim().split('\n').pop())
    assert.equal(made.length, 2)
    for (const d of made) {
      assert.equal(path.dirname(d), tmp)
      assert.equal(fs.existsSync(d), false, `${d} 沒有清掉`)
    }
    assert.deepEqual(fs.readdirSync(tmp), [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('#5131 安裝程式測試的 tmp 與 world 開的資料夾，程序結束後都不在了', { skip }, () => {
  const tmp = freshTmp()
  try {
    const out = runIn(tmp, ['--input-type=module', '-e', `
      import { tmp, world } from ${JSON.stringify(helper('install-sh-world.mjs'))}
      const a = tmp()
      const w = await world()
      console.log(JSON.stringify([a, w.dir]))
    `])
    const made = JSON.parse(out.trim().split('\n').pop())
    for (const d of made) assert.equal(fs.existsSync(d), false, `${d} 沒有清掉`)
    assert.deepEqual(left(tmp, 'asn-dl-'), [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('#5131 跑完安裝程式那批測試，暫存資料夾裡 asn-dl-* 的數量不增加', { skip }, () => {
  const tmp = freshTmp()
  try {
    const out = runIn(tmp, ['--test', '--test-reporter=tap', ...INSTALL_TESTS])
    assert.match(out, /^# pass [1-9]/m)
    assert.deepEqual(left(tmp, 'asn-dl-'), [])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
