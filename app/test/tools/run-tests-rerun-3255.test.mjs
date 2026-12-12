import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { RERUN_LIMIT_MS, SPLIT_ERROR, runSuite, splitFiles } from '../../../ci/run-tests-lib.mjs'

const FIX = fileURLToPath(new URL('./fixtures-3255/', import.meta.url))
const fix = name => path.join(FIX, `${name}.fix.mjs`)
const cleanEnv = extra => { const e = { ...process.env, ...extra }; delete e.NODE_TEST_CONTEXT; return e }

function suite(names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-3255-'))
  const said = []
  const code = runSuite({ nodeArgs: ['--test'], files: names.map(fix), cwd: FIX, env: cleanEnv({ ASN_FIX_DIR: dir }), xvfb: false, limitMs: 120000, say: l => said.push(l), stdio: 'pipe' })
  const count = n => (fs.existsSync(path.join(dir, `${n}.count`)) ? Number(fs.readFileSync(path.join(dir, `${n}.count`), 'utf8')) : 0)
  return { code, said, count }
}

test('#3255 執行器切包錯誤：只重跑那一個檔、寫明、重跑過了就算過', () => {
  const r = suite(['flaky', 'fine'])
  assert.equal(r.code, 0, r.said.join('\n'))
  assert.equal(r.count('flaky'), 2, '那個檔跑了兩次')
  assert.equal(r.count('fine'), 1, '別的檔不重跑')
  assert.equal(r.said.filter(l => l.includes('執行器切包錯誤') && l.includes('已單獨重跑一次')).length, 1, r.said.join('\n'))
  assert.ok(r.said.some(l => l.includes('重跑通過')))
})

test('#3255 重跑也紅就算紅，而且只重跑一次', () => {
  const r = suite(['always', 'fine'])
  assert.equal(r.code, 1)
  assert.equal(r.count('always'), 2)
  assert.ok(r.said.some(l => l.includes('重跑仍然失敗，算紅')), r.said.join('\n'))
})

test('#3255 別的錯誤一律不重跑；同時有別的失敗，切包的那個也不重跑', () => {
  const only = suite(['bad', 'fine'])
  assert.equal(only.code, 1)
  assert.equal(only.count('bad'), 1)
  assert.deepEqual(only.said, [])
  const mixed = suite(['flaky', 'bad'])
  assert.equal(mixed.code, 1)
  assert.equal(mixed.count('flaky'), 1)
  assert.equal(mixed.count('bad'), 1)
  assert.deepEqual(mixed.said, [])
})

test('#3255 全部通過時不重跑、不出聲', () => {
  const r = suite(['fine'])
  assert.deepEqual([r.code, r.count('fine'), r.said], [0, 1, []])
})

test('#3255 分辨結果：真的 TAP 裡，頂層檔案帶切包錯誤的才算要重跑', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-3255-'))
  const tap = path.join(dir, 'r.tap')
  const names = ['flaky', 'bad', 'fine']
  spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-reporter-destination=${tap}`, ...names.map(fix)], { cwd: FIX, env: cleanEnv({ ASN_FIX_DIR: dir }), stdio: 'pipe' })
  const got = splitFiles(fs.readFileSync(tap, 'utf8'))
  assert.deepEqual(got.files.map(f => path.basename(f)), ['flaky.fix.mjs'])
  assert.ok(got.others >= 1, '壞的那個檔算別的失敗')
  assert.deepEqual(splitFiles('ok 1 - a\n# pass 1'), { files: [], others: 0 })
})

test('#3255 成因可重現：Node 測試執行器把兩則訊息在長度欄位的 0xFF 後面切開，會丟出同一句錯誤；一次餵完正常', () => {
  const script = fileURLToPath(new URL('./fixtures-3255/split-repro.cjs', import.meta.url))
  const r = spawnSync(process.execPath, ['--expose-internals', script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const got = JSON.parse(r.stdout)
  assert.equal(got.whole, 'ok', '一次餵完一定正常')
  const bad = Object.entries(got.cuts).filter(([, v]) => v !== 'ok')
  for (const [, v] of bad) assert.ok(v.includes(SPLIT_ERROR), `只該有這一句錯誤：${v}`)
})

test('#3255 整套固定有一支 TODO 的 not ok：它不算別的失敗，切包的那個檔照樣重跑', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: /w/app/test/ui/a.test.mjs',
    `# Error: ${SPLIT_ERROR}.`,
    'not ok 1 - /w/app/test/ui/a.test.mjs',
    '  ---',
    "  error: 'test failed'",
    '  ...',
    'not ok 2 - 缺口：Codex 視窗應該能「關閉」 # TODO 電腦端只會找 Claude 的視窗',
    '  ---',
    '  ...',
    'not ok 3 - 略過的 # SKIP 原因',
  ].join('\n')
  assert.deepEqual(splitFiles(tap), { files: ['/w/app/test/ui/a.test.mjs'], others: 0 })
  assert.deepEqual(splitFiles(tap.replace('# TODO', '#')).others, 1, '沒有 TODO 標記就是別的失敗')
})

test('#3255 守門：整套的入口 ci/run-tests.mjs 真的呼叫 runSuite（npm test 走的就是它）', () => {
  const src = fs.readFileSync(new URL('../../../ci/run-tests.mjs', import.meta.url), 'utf8')
  assert.match(src, /import \{ runSuite \} from '\.\/run-tests-lib\.mjs'/)
  assert.match(src, /process\.exit\(runSuite\(\{ nodeArgs, files,/)
  assert.ok(!src.includes('spawnSync'), '入口不再自己直接跑 node --test')
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.scripts.test, 'node ../ci/run-tests.mjs')
})

const splitTap = ['TAP version 13', `# Error: ${SPLIT_ERROR}.`, 'not ok 1 - test/ui/a.test.mjs', '  ---', "  error: 'test failed'", '  ...'].join('\n')
const tapPathOf = args => args.find(a => a.startsWith('--test-reporter-destination=') && a.endsWith('.tap')).split('=')[1]

test('#3255 整套逾時或程序出錯被收掉：就算 tap 裡有切包錯誤也不重跑，回紅', () => {
  for (const failure of [{ error: { code: 'ETIMEDOUT' }, status: null }, { error: { code: 'ENOENT' }, status: null }, { status: null }]) {
    const calls = []
    const code = runSuite({ nodeArgs: ['--test'], files: ['a'], cwd: '/w', env: {}, xvfb: false, limitMs: 60000, say: () => {}, run: (cmd, args) => { calls.push(args); fs.writeFileSync(tapPathOf(args), splitTap); return failure } })
    assert.equal(code, 1, JSON.stringify(failure))
    assert.equal(calls.length, 1, `只呼叫一次：${JSON.stringify(failure)}`)
  }
})

test('#3255 重跑單一檔的時限比整套短（五分鐘），整套照原本的時限', () => {
  const limits = []
  const code = runSuite({ nodeArgs: ['--test'], files: ['a'], cwd: '/w', env: {}, xvfb: false, limitMs: 20 * 60 * 1000, say: () => {}, run: (cmd, args, opts) => { limits.push(opts.timeout); if (limits.length === 1) fs.writeFileSync(tapPathOf(args), splitTap); return { status: limits.length === 1 ? 1 : 0 } } })
  assert.equal(code, 0)
  assert.deepEqual(limits, [20 * 60 * 1000, RERUN_LIMIT_MS])
  assert.equal(RERUN_LIMIT_MS, 5 * 60 * 1000)
})
