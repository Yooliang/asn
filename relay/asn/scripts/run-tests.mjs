// 跑 test/ 底下（含子資料夾 ui／rust／tools／logic）所有 *.test.mjs；Linux 且沒有 DISPLAY 時用 xvfb-run（雲端 VM／CI 跑 --shot e2e 需要）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { root } from './root.mjs'
import { webkitEnv } from './webkit-env.mjs'

// 測試依「測什麼」放在 test/{ui,rust,tools,logic}/，所以要往子資料夾找；下面這幾個資料夾放的是共用小函式、固定樣本、基準檔、規則表，不是測試
// （text-rules/text-rules.test.mjs 是一行註解的廢檔，node --test 會把它算成 1 個案例，所以整個 text-rules/ 不掃；廢檔刪掉之後這行不必動）。
// 排序仍照檔名（不含資料夾），和搬進子資料夾之前的執行順序一致
const NON_TEST_DIRS = new Set(['fixtures', 'helpers', 'golden', 'name-key-baseline', 'text-rules'])
function findTests(dir, rel) {
  const found = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!NON_TEST_DIRS.has(e.name)) found.push(...findTests(path.join(dir, e.name), path.join(rel, e.name))) }
    else if (e.name.endsWith('.test.mjs')) found.push(path.join(rel, e.name))
  }
  return found
}
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const tests = findTests(path.join(root, 'test'), 'test').sort((a, b) => byName(path.basename(a), path.basename(b)) || byName(a, b))
// 單支逾時＋整套時限：測試失敗沒關假後台時不會一直掛著（曾掛十二小時）。不用 --test-force-exit：Windows 上會在結束時觸發 libuv 斷言崩潰（假紅）
const nodeArgs = ['--test', '--test-timeout=120000', ...tests]
const RUN_LIMIT_MS = 20 * 60 * 1000   // 整套最多 20 分鐘，超過就收掉並當失敗
const useXvfb = process.platform === 'linux' && !process.env.DISPLAY
const env = { ...process.env }
Object.assign(env, webkitEnv())

const r = useXvfb
  ? spawnSync('xvfb-run', ['-a', process.execPath, ...nodeArgs], { cwd: root, stdio: 'inherit', env, timeout: RUN_LIMIT_MS })
  : spawnSync(process.execPath, nodeArgs, { cwd: root, stdio: 'inherit', env, timeout: RUN_LIMIT_MS })

if (r.error?.code === 'ETIMEDOUT') console.error(`測試超過 ${RUN_LIMIT_MS / 60000} 分鐘沒結束，已收掉（多半是某支測試失敗後沒關假後台）`)
process.exit(typeof r.status === 'number' ? r.status : 1)
