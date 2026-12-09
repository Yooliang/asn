// 跑 test/ 底下（含子資料夾 ui／rust／tools／logic）所有 *.test.mjs，加上 pi 外掛的 ../plugins/pi/test（#3226：以前沒有任何 CI 步驟跑它）；Linux 且沒有 DISPLAY 時用 xvfb-run（雲端 VM／CI 跑 --shot e2e 需要）。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { root } from '../build/lib/root.mjs'
import { webkitEnv } from '../build/lib/webkit-env.mjs'
import { testFilesUnder } from './fixed-sleeps.mjs'

// 排序仍照檔名（不含資料夾），和搬進子資料夾之前的執行順序一致
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const PI_TEST = path.join('..', 'plugins', 'pi', 'test')
const tests = [...testFilesUnder(path.join(root, 'test')).map(f => path.join('test', f)), ...testFilesUnder(path.join(root, PI_TEST)).map(f => path.join(PI_TEST, f))].sort((a, b) => byName(path.basename(a), path.basename(b)) || byName(a, b))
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
