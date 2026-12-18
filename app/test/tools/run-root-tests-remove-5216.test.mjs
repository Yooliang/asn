import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { runAll } from '../../../ci/run-root-tests.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

function suite() {
  const dir = tmpDir('asn-5216-')
  fs.writeFileSync(path.join(dir, 'a.test.mjs'), "import test from 'node:test'\ntest('過', () => {})\n")
  return dir
}

async function runWith(fail) {
  const dir = suite()
  const real = fs.rmSync, realErr = console.error
  const errs = [], seen = new Set()
  let first = 0
  fs.rmSync = (p, o) => {
    if (path.basename(p).startsWith('asn-rrt-')) {
      seen.add(p)
      first ||= performance.now()
      const err = fail(performance.now() - first)
      if (err) throw Object.assign(new Error(`${err}: rmdir '${p}'`), { code: err })
    }
    return real(p, o)
  }
  console.error = (...a) => errs.push(a.join(' '))
  let ticks = 0
  const tick = setInterval(() => { if (first) ticks++ }, 50)
  try {
    const out = await runAll(['a.test.mjs'], { cwd: dir, dir: '.', log: () => {} })
    return { out, errs, seen: [...seen], left: [...seen].filter(p => fs.existsSync(p)), ticks }
  } finally {
    clearInterval(tick)
    fs.rmSync = real
    console.error = realErr
    for (const p of seen) real(p, { recursive: true, force: true })
  }
}

test('#5216 總腳本刪暫存資料夾刪不掉時，每個資料夾寫一行原文，不再吞掉', async () => {
  const { out, errs, seen } = await runWith(() => 'EACCES')
  assert.equal(out.code, 0)
  assert.equal(seen.length, 2, '每支自己的與整批共用的各一個')
  for (const p of seen) {
    assert.equal(errs.filter(l => l === `測試開的暫存資料夾刪不掉，留在 ${p}：EACCES EACCES: rmdir '${p}'`).length, 1, errs.join('\n'))
  }
})

test('#5216 總腳本刪暫存資料夾遇到鎖檔兩秒：等到放手刪掉、不寫刪不掉，等的時候不卡住其他工作', async () => {
  const { out, errs, seen, left, ticks } = await runWith(since => since < 2000 ? 'EBUSY' : null)
  assert.equal(out.code, 0)
  assert.equal(seen.length, 2)
  assert.deepEqual(left, [], '刪完的時候還有資料夾在')
  assert.deepEqual(errs.filter(l => l.includes('刪不掉')), [])
  assert.ok(ticks >= 20, `第一次刪不掉之後計時器只跑了 ${ticks} 次`)
})
