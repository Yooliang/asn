import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { buildSite, readWithRef } from '../../../build/lib/site-build.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const rules = { renames: [], forbidden: GENERIC_FORBIDDEN }
const made = []
const outOf = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-build-test-'))
  made.push(dir)
  return path.join(dir, 'dist')
}
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })
const base = out => ({ repo: repoRoot, out, prep: false, tmpName: 'site-build-test-stage-', loadRules: async () => rules })

test('#4389 共用建置：各站只寫自己那段，輸出經換名與掃描後才放到 dist', async () => {
  const out = outOf()
  const seen = {}
  const result = await buildSite({
    ...base(out),
    write: async ({ staging, built }) => {
      seen.ui = fs.existsSync(path.join(staging, 'app', 'ui', 'lib', 'core', 'host.mjs'))
      fs.mkdirSync(built, { recursive: true })
      fs.writeFileSync(path.join(built, 'a.txt'), '連到 https://real.example.net/x 看看')
      return { n: 1 }
    },
  })
  assert.deepEqual(result, { n: 1 })
  assert.equal(seen.ui, true, '來源要先放進暫存資料夾')
  assert.equal(fs.readFileSync(path.join(out, 'a.txt'), 'utf8'), '連到 https://example.com 看看', '站外網址要先換掉')
})

test('#4389 共用建置：掃到不該出現的字就丟錯，上一次的 dist 也不留', async () => {
  const out = outOf()
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'old.txt'), '上一次的輸出')
  const noRename = { ...base(out), loadRules: async () => ({ renames: [], forbidden: GENERIC_FORBIDDEN }) }
  await assert.rejects(
    buildSite({ ...noRename, write: async ({ built }) => { fs.mkdirSync(built, { recursive: true }); fs.writeFileSync(path.join(built, 'b.txt'), 'C:\\Users\\someone\\secret') } }),
    /輸出裡還有不該出現的字/,
  )
  assert.equal(fs.existsSync(out), false, '失敗時不可以留著上一次的 dist')
})

test('#4389 共用建置：--with 只收一支分支、看不懂的參數直接丟錯', () => {
  assert.equal(readWithRef([], 'x'), '')
  assert.equal(readWithRef(['--with', 'feature/a'], 'x'), 'feature/a')
  assert.equal(readWithRef(['--with=feature/b'], 'x'), 'feature/b')
  assert.throws(() => readWithRef(['--with', 'a', '--with', 'b'], 'x'), /一次只收一支/)
  assert.throws(() => readWithRef(['--bogus'], 'node site_demo/build.mjs'), /看不懂的參數：--bogus/)
})

test('#4389 共用建置：demo 的建置走共用框架，不自己再寫一份暫存、換名、掃描', () => {
  const src = fs.readFileSync(new URL('../../../site_demo/build.mjs', import.meta.url), 'utf8')
  assert.match(src, /buildSite\(/)
  for (const own of ['stageSource', 'runPrep', 'renameTree', 'scanTree', 'mkdtempSync']) assert.ok(!src.includes(own), `site_demo/build.mjs 不該再自己呼叫 ${own}`)
})
