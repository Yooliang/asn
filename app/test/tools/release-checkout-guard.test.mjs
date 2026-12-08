// #2802 發版 workflow 的每個 checkout 都不留憑證；演練檔另外不准 run 區塊內插、吞錯、continue-on-error。
// 放在獨立的檔：原本那幾支發版守門受檔案長度限制，不能再長。規則本體在 helpers/workflow-model.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, checkoutProblems, runProblems } from '../helpers/workflow-model.mjs'

const read = name => fs.readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 解析後套規則；壞例子本身要是合法的 YAML，否則只是被解析失敗擋下，沒測到那條規則 */
const problems = (src, name, rule) => {
  const { wf, error } = loadWorkflow(src, name)
  assert.equal(error, undefined)
  return rule(wf)
}

const CASES = [['asn-release.yml', 7], ['asn-release-android.yml', 5], ['asn-release-rehearsal.yml', 2]]
for (const [name, count] of CASES) {
  test(`#2802 ${name}：${count} 個 checkout 都不留憑證；任何一個改成 true 都會紅`, () => {
    const src = read(name)
    const rule = wf => checkoutProblems(wf, count)
    assert.deepEqual(problems(src, name, rule), [])
    assert.equal(src.split('persist-credentials: false').length - 1, count)
    for (let i = 0; i < count; i++) {
      let n = 0
      const bad = src.replace(/persist-credentials: false/g, m => (n++ === i ? 'persist-credentials: true' : m))
      assert.ok(problems(bad, name, rule).some(m => /checkout 沒有 persist-credentials: false/.test(m)), `第 ${i + 1} 個`)
    }
  })
}

test('#2802 演練檔：run 區塊不內插、不吞錯，整份不准 continue-on-error；壞例子會紅', () => {
  const name = 'asn-release-rehearsal.yml'
  const src = read(name)
  const rule = wf => runProblems(wf, { min: 8 })
  const has = (bad, re) => problems(bad, name, rule).some(m => re.test(m))
  assert.deepEqual(problems(src, name, rule), [])
  assert.ok(src.includes('    timeout-minutes: 90'), '壞例子的替換目標不存在')
  assert.ok(has(src.replace('    timeout-minutes: 90', '    continue-on-error: true\n    timeout-minutes: 90'), /continue-on-error/))
  assert.ok(has(`${src}\n      - run: echo "\${{ github.ref_name }}"\n`, /run 內不准/))
})
