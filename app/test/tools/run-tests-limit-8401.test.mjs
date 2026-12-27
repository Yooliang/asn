import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#8401 整套測試上限至少 35 分鐘，跑兩次仍在發版打包工作的時限內', () => {
  const limit = Number(/^const RUN_LIMIT_MS = (\d+) \* 60 \* 1000$/m.exec(read('ci/run-tests.mjs'))?.[1])
  const job = Number(/\n {2}desktop:\n(?: {4}.*\n)*? {4}timeout-minutes: (\d+)\n/.exec(read('.github/workflows/asn-release.yml'))?.[1])
  assert.ok(limit >= 35, `整套上限 ${limit} 分鐘`)
  assert.ok(limit * 2 < job, `整套上限 ${limit} 分鐘，打包工作 ${job} 分鐘`)
})
