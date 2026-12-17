// 跑 test/ 底下（含子資料夾 ui／rust／tools／logic）所有 *.test.mjs，加上 pi 外掛的 ../plugins/pi/test（#3226：以前沒有任何 CI 步驟跑它）；Linux 且沒有 DISPLAY 時用 xvfb-run（雲端 VM／CI 跑 --shot e2e 需要）。
import path from 'node:path'
import process from 'node:process'
import { root } from '../build/lib/root.mjs'
import { webkitEnv } from '../build/lib/webkit-env.mjs'
import { testFilesUnder } from './fixed-sleeps.mjs'
import { runSuite } from './run-tests-lib.mjs'

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const PI_TEST = path.join('..', 'plugins', 'pi', 'test')
const SITE_TEST = path.join('..', 'site_console', 'test')
const tests = [...testFilesUnder(path.join(root, 'test')).map(f => path.join('test', f)), ...testFilesUnder(path.join(root, PI_TEST)).map(f => path.join(PI_TEST, f)), ...testFilesUnder(path.join(root, SITE_TEST)).map(f => path.join(SITE_TEST, f))].sort((a, b) => byName(path.basename(a), path.basename(b)) || byName(a, b))
const nodeArgs = ['--test', '--test-timeout=120000']
const files = tests
const RUN_LIMIT_MS = 20 * 60 * 1000
const useXvfb = process.platform === 'linux' && !process.env.DISPLAY
const env = { ...process.env }
Object.assign(env, webkitEnv())

process.exit(runSuite({ nodeArgs, files, cwd: root, env, xvfb: useXvfb, limitMs: RUN_LIMIT_MS }))
