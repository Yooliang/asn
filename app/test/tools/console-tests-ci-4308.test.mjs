import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = p => fs.readFileSync(new URL(p, root), 'utf8')

test('#4308 site_console 的測試有 CI 在跑，改壞會紅', () => {
  const testFiles = fs.readdirSync(new URL('site_console/test/', root)).filter(f => f.endsWith('.test.mjs'))
  assert.ok(testFiles.length > 0, 'site_console/test 底下要有測試檔')
  const cases = testFiles.reduce((n, f) => n + (read(`site_console/test/${f}`).match(/^\s*(?:test|it)\(/gm) ?? []).length, 0)
  assert.ok(cases > 0, '測試檔裡要有真的測試，不能被掏空')
  const lines = read('.github/workflows/asn-node-tests.yml').split('\n').filter(line => !/^\s*#/.test(line))
  const at = lines.findIndex(line => /^\s+working-directory: site_console\s*$/.test(line))
  assert.ok(at >= 0, 'Node 測試 workflow 要有一步在 site_console 跑測試')
  let start = at
  while (start > 0 && !/^\s+- /.test(lines[start])) start--
  let end = at + 1
  while (end < lines.length && !/^\s+- /.test(lines[end]) && !/^ {0,2}\S/.test(lines[end])) end++
  const step = lines.slice(start, end).join('\n')
  assert.match(step, /^\s+run: node --test\s*$/m, '這一步要跑 node --test')
  assert.doesNotMatch(step, /continue-on-error|\|\| true|set \+e|^\s+if:/m, '這一步不准吞掉失敗或被條件略過')
})
