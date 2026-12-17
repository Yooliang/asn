// 以前沒有任何 CI 步驟跑 plugins/pi/test，「視窗名限長」測試紅了很久沒人看見（asn#3226）。
// 守門：ci/run-tests.mjs（npm test 與 CI 的 Node 測試都跑它）要包含 pi 外掛的測試資料夾；資料夾裡真的有測試檔。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testFilesUnder } from '../../../ci/fixed-sleeps.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('npm test 的測試清單包含 plugins/pi/test', () => {
  const runner = fs.readFileSync(path.join(APP, '../ci/run-tests.mjs'), 'utf8')
  assert.match(runner, /PI_TEST = path\.join\('\.\.', 'plugins', 'pi', 'test'\)/)
  assert.match(runner, /testFilesUnder\(path\.join\(root, PI_TEST\)\)/, '清單要真的掃 pi 的測試資料夾')
  assert.ok(testFilesUnder(path.join(APP, '../plugins/pi/test')).length >= 4, 'pi 外掛的測試檔都在')
})

test('npm test 的測試清單包含 site_console/test（#4642：合併工具的判斷拿掉，CI 要紅）', () => {
  const runner = fs.readFileSync(path.join(APP, '../ci/run-tests.mjs'), 'utf8')
  assert.match(runner, /SITE_TEST = path\.join\('\.\.', 'site_console', 'test'\)/)
  assert.match(runner, /testFilesUnder\(path\.join\(root, SITE_TEST\)\)/, '清單要真的掃站台的測試資料夾')
  assert.ok(testFilesUnder(path.join(APP, '../site_console/test')).length >= 10, '站台的測試檔都在')
})
