import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildAll, EDGE_VERSION, SRC } from '../build.mjs'
import { skillDir, tmp } from './_helpers.mjs'

const read = f => fs.readFileSync(path.join(skillDir, f), 'utf8').replace(/\r\n/g, '\n')
const SOURCE_DIRS = ['node', 'bash', 'python']
const listSources = () => SOURCE_DIRS.flatMap(d => fs.readdirSync(path.join(SRC, d)).map(f => `${d}/${f}`)).sort()

test('官網那份技能文件與版本檔是產物：重跑 node plugins/cloud-agent/build.mjs 的結果要和已提交的逐字相同', () => {
  const built = buildAll()
  assert.equal(read('asn-cloud-agent.md'), built.md, '原始碼或樣板改了，要重跑 node plugins/cloud-agent/build.mjs 再提交產物；不要直接改官網那份文件')
  assert.equal(read('version.json'), built.versionJson)
  assert.equal(fs.readFileSync(EDGE_VERSION, 'utf8').replace(/\r\n/g, '\n'), built.edgeVersion, '後台告訴雲端代理的最新版也是產物，跟範本版號一起重跑')
})

test('樣板的每個佔位都有對應的原始碼檔，原始碼資料夾裡的每個檔都被樣板用到恰好一次', () => {
  const { used } = buildAll()
  assert.deepEqual([...used].sort(), listSources())
  assert.equal(new Set(used).size, used.length, '同一個檔在樣板裡出現多次')
  assert.doesNotMatch(read('asn-cloud-agent.md'), /\{\{檔:/, '產物裡不能留著沒換掉的佔位')
})

test('原始碼檔語法正確：bash 與 python 各自檢查（node 的在 runtime 測試裡檢查）', () => {
  const sh = spawnSync('bash', ['-n', path.join(SRC, 'bash/start.sh')], { encoding: 'utf8' })
  assert.equal(sh.status, 0, sh.stderr)
  const d = tmp()
  try {
    const py = spawnSync('python3', ['-I', '-c', 'import sys; compile(open(sys.argv[1], encoding="utf8").read(), "poll.py", "exec")', path.join(SRC, 'python/poll.py')], { encoding: 'utf8', cwd: d })
    assert.equal(py.status, 0, py.stderr)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('原始碼檔一律 LF 換行（官網文件的雜湊以 LF 計）', () => {
  for (const f of listSources()) assert.ok(!fs.readFileSync(path.join(SRC, f), 'utf8').includes('\r'), f)
})
