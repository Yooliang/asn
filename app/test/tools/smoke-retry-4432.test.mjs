import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONNECTION_ERROR_CODES, isConnectionOnly, runWithRetry, warmUp } from '../smoke/lib/smoke-retry.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const driver = fs.readFileSync(path.join(here, '../smoke/smoke-ui.mjs'), 'utf8')
const netError = code => `瀏覽器錯誤：Failed to load resource: net::${code} http://127.0.0.1:53021/parts/style-settings.css`
const recorder = () => { const lines = []; return { lines, log: line => lines.push(line) } }
const scripted = results => { const calls = { n: 0 }; return { calls, run: async () => results[Math.min(calls.n++, results.length - 1)] } }

test('#4432 連線層錯誤：打包機 log 裡的原文與清單裡每個錯誤碼都認得', () => {
  assert.equal(isConnectionOnly([netError('ERR_NO_BUFFER_SPACE')]), true)
  for (const code of CONNECTION_ERROR_CODES) assert.equal(isConnectionOnly([netError(code)]), true, code)
  assert.equal(isConnectionOnly([netError('ERR_NO_BUFFER_SPACE'), netError('ERR_CONNECTION_RESET')]), true)
})

test('#4432 不是連線層錯誤的一律不算：頁面例外、console.error、沒掛上、別的網路錯誤、空清單', () => {
  const others = [
    '未捕捉例外：TypeError: x is not a function',
    'console.error：Failed to load resource: net::ERR_NO_BUFFER_SPACE',
    '沒有掛上：106 個檔案一直沒載完',
    netError('ERR_ABORTED'),
    netError('ERR_NAME_NOT_RESOLVED'),
    netError('ERR_CONNECTION_RESET_BY_PEER_X'),
    '瀏覽器錯誤：Failed to load resource: the server responded with a status of 404 (Not Found) http://127.0.0.1:53021/x.css',
    '探測失敗：ERR_NO_BUFFER_SPACE',
  ]
  for (const p of others) assert.equal(isConnectionOnly([p]), false, p)
  assert.equal(isConnectionOnly([]), false)
  assert.equal(isConnectionOnly(undefined), false)
  assert.equal(isConnectionOnly('瀏覽器錯誤：net::ERR_NO_BUFFER_SPACE'), false)
})

test('#4432 混合：連線層錯誤旁邊還有別的問題就不算，不能拿重跑蓋掉真問題', () => {
  assert.equal(isConnectionOnly([netError('ERR_NO_BUFFER_SPACE'), '未捕捉例外：boom']), false)
  assert.equal(isConnectionOnly(['沒有掛上：x', netError('ERR_NO_BUFFER_SPACE')]), false)
})

test('#4432 重試：只有連線層錯誤才重跑，且只重跑一次，第二次的結果當結果並寫一行 log', async () => {
  const { lines, log } = recorder()
  const good = { problems: [], missing: [], shot: '' }
  const { calls, run } = scripted([{ problems: [netError('ERR_NO_BUFFER_SPACE')], missing: [] }, good])
  const r = await runWithRetry(run, 'list-line-compose-ui', { log })
  assert.equal(r, good)
  assert.equal(calls.n, 2)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /list-line-compose-ui/)
  assert.match(lines[0], /ERR_NO_BUFFER_SPACE/)
})

test('#4432 重試：重跑後還是連線層錯誤，照報、不再重跑第三次', async () => {
  const { lines, log } = recorder()
  const again = { problems: [netError('ERR_CONNECTION_RESET')], missing: [] }
  const { calls, run } = scripted([{ problems: [netError('ERR_NO_BUFFER_SPACE')], missing: [] }, again])
  const r = await runWithRetry(run, 'list', { log })
  assert.equal(r, again)
  assert.equal(calls.n, 2)
  assert.equal(lines.length, 1)
})

test('#4432 重試：其他錯誤、混合錯誤、沒問題都只跑一次、不寫 log', async () => {
  for (const problems of [[], ['未捕捉例外：boom'], ['沒有掛上：106 個檔案一直沒載完'], [netError('ERR_NO_BUFFER_SPACE'), '未捕捉例外：boom']]) {
    const { lines, log } = recorder()
    const first = { problems, missing: [] }
    const { calls, run } = scripted([first, { problems: [], missing: [] }])
    const r = await runWithRetry(run, 'list', { log })
    assert.equal(r, first, JSON.stringify(problems))
    assert.equal(calls.n, 1, JSON.stringify(problems))
    assert.deepEqual(lines, [])
  }
})

test('#4432 重試：測試程序自己丟的錯不吞掉也不重試，交給呼叫端', async () => {
  const { calls, run } = scripted([])
  const boom = async () => { calls.n++; throw new Error('測試程序壞了') }
  await assert.rejects(() => runWithRetry(boom, 'list', { log: () => {} }), /測試程序壞了/)
  assert.equal(calls.n, 1)
})

test('#4432 暖機：載完了不寫 log；沒載完或丟錯只寫一行 log、不丟錯、不算結果', async () => {
  const quiet = recorder()
  await warmUp(async () => ({ ok: true }), { log: quiet.log })
  assert.deepEqual(quiet.lines, [])
  const slow = recorder()
  await warmUp(async () => ({ ok: false, why: '106 個檔案一直沒載完' }), { log: slow.log })
  assert.equal(slow.lines.length, 1)
  assert.match(slow.lines[0], /106 個檔案一直沒載完/)
  const broken = recorder()
  await warmUp(async () => { throw new Error('分頁開不起來') }, { log: broken.log })
  assert.equal(broken.lines.length, 1)
  assert.match(broken.lines[0], /分頁開不起來/)
})

test('#4432 接線：冒煙驅動在第一個情境前暖機、每個情境都包重試、重試不重複記情境名', () => {
  assert.match(driver, /from '\.\/lib\/smoke-retry\.mjs'/)
  const runAll = driver.slice(driver.indexOf('async function runAll'))
  const warm = runAll.indexOf('warmUpFirst(')
  const loop = runAll.indexOf('for (const sc of scenarios)')
  assert.ok(warm > 0 && loop > warm, '暖機要在情境迴圈之前')
  assert.match(runAll, /runWithRetry\(\(\) => runScenario\(cdp, sc, base\), sc\.name\)/)
  assert.equal(runAll.split('ran.push(').length - 1, 1, '情境名只記一次')
  assert.ok(runAll.indexOf('ran.push(') < runAll.indexOf('runWithRetry('), '情境名在重試外面記')
  assert.match(driver, /openReproduciblePage\(cdp, scenarios\[0\]/)
})
