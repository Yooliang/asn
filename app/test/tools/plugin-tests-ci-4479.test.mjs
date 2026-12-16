import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = p => fs.readFileSync(new URL(p, root), 'utf8')

test('#4479 plugins/muse 的 Python 測試有 CI 在跑，改壞會紅', () => {
  const pythonTests = fs.readdirSync(new URL('plugins/muse/test/', root)).filter(f => f.startsWith('test_') && f.endsWith('.py'))
  assert.ok(pythonTests.length > 0, 'plugins/muse/test 底下要有 Python 測試檔')
  const cases = pythonTests.reduce((n, f) => n + (read(`plugins/muse/test/${f}`).match(/^\s+def test_/gm) ?? []).length, 0)
  assert.ok(cases > 0, 'Python 測試檔裡要有真的測試，不能被掏空')
  const lines = read('.github/workflows/asn-node-tests.yml').split('\n').filter(line => !/^\s*#/.test(line))
  const at = lines.findIndex(line => /^\s+run: python3 -m unittest discover -s plugins\/muse\/test\s*$/.test(line))
  assert.ok(at >= 0, 'Node 測試 workflow 要有一步跑 plugins/muse 的 Python 測試')
  let start = at
  while (start > 0 && !/^\s+- /.test(lines[start])) start--
  let end = at + 1
  while (end < lines.length && !/^\s+- /.test(lines[end])) end++
  assert.doesNotMatch(lines.slice(start, end).join('\n'), /continue-on-error|\|\| true|set \+e|^\s+if:/m, '這一步不准吞掉失敗或被條件略過')
})
