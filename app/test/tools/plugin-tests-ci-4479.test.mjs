import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = p => fs.readFileSync(new URL(p, root), 'utf8')

const stepLines = runPattern => {
  const lines = read('.github/workflows/asn-node-tests.yml').split('\n').filter(line => !/^\s*#/.test(line))
  const at = lines.findIndex(line => runPattern.test(line))
  assert.ok(at >= 0, 'Node 測試 workflow 要有這一步')
  let start = at
  while (start > 0 && !/^\s+- /.test(lines[start])) start--
  let end = at + 1
  while (end < lines.length && !/^\s+- /.test(lines[end]) && !/^ {0,2}\S/.test(lines[end])) end++
  return lines.slice(start, end).join('\n')
}

test('#4479 plugins/muse 的 Python 測試有 CI 在跑，改壞會紅', () => {
  const pythonTests = fs.readdirSync(new URL('plugins/muse/test/', root)).filter(f => f.startsWith('test_') && f.endsWith('.py'))
  assert.ok(pythonTests.length > 0, 'plugins/muse/test 底下要有 Python 測試檔')
  const cases = pythonTests.reduce((n, f) => n + (read(`plugins/muse/test/${f}`).match(/^\s+def test_/gm) ?? []).length, 0)
  assert.ok(cases > 0, 'Python 測試檔裡要有真的測試，不能被掏空')
  const step = stepLines(/^\s+run: python3 -m unittest discover -s plugins\/muse\/test\s*$/)
  assert.doesNotMatch(step, /continue-on-error|\|\| true|set \+e|^\s+if:/m, '這一步不准吞掉失敗或被條件略過')
})

test('#4479 plugins/claude-mod 的測試有 CI 在跑，改壞會紅', () => {
  const modTests = fs.readdirSync(new URL('plugins/claude-mod/hooks/', root)).filter(f => f.endsWith('.test.ts'))
  assert.ok(modTests.length > 0, 'plugins/claude-mod/hooks 底下要有 .test.ts 測試檔')
  for (const f of modTests) {
    assert.match(read(`plugins/claude-mod/hooks/${f}`), /from 'claude-code\/testing'/, `${f} 要用 claude-code/testing 寫`)
    assert.ok((read(`plugins/claude-mod/hooks/${f}`).match(/^test\(/gm) ?? []).length > 0, `${f} 裡要有真的測試，不能被掏空`)
  }
  for (const shim of ['ci/claude-mod-testing.mjs', 'ci/claude-mod-test-loader.mjs', 'ci/run-claude-mod-tests.mjs']) {
    assert.ok(!fs.existsSync(new URL(shim, root)), `${shim} 是自寫的對照層，比正版寬，不准留著`)
  }
  const step = stepLines(/plugin test plugins\/claude-mod/)
  assert.match(step, /^\s+run: npx --yes @anthropic-ai\/claude-code@2\.1\.336 plugin test plugins\/claude-mod\s*$/m, '要用釘住版本的正版 claude plugin test 跑，不准換成沒釘版本或自寫執行器')
  assert.doesNotMatch(step, /continue-on-error|\|\| true|set \+e|^\s+if:/m, '這一步不准吞掉失敗或被條件略過')
})

test('#5162 plugins/muse 的 Python 測試吃的共用測試資料，只改資料的 PR 也會跑到那一步', () => {
  const python = fs.readdirSync(new URL('plugins/muse/test/', root)).filter(f => f.endsWith('.py')).map(f => read(`plugins/muse/test/${f}`)).join('\n')
  const vectors = [...python.matchAll(/^\w+ = load\("([^"]+)"\)$/gm)].map(m => `shared/test-vectors/${m[1]}`)
  assert.ok(vectors.length >= 2, '找不到 Python 測試讀的共用測試資料')
  const pattern = read('.github/workflows/asn-node-tests.yml').match(/grep -Eq '([^']+)'; then plugins=true; fi/)?.[1]
  assert.ok(pattern, '找不到決定要不要跑外掛測試的那一行')
  for (const file of [...vectors, 'plugins/muse/ledger_rules.py']) {
    assert.ok(fs.existsSync(new URL(file, root)), file)
    assert.match(file, new RegExp(pattern), `只改 ${file} 也要跑外掛測試`)
  }
  assert.doesNotMatch('shared/test-vectors/other.json', new RegExp(pattern))
})
