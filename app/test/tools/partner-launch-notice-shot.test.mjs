import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { defaultExe, e2eTmpDir, runShot, shotCaptureSupported } from '../smoke/shots/shot.mjs'
import { assertShotNotBlank } from '../shot-png.mjs'

const SHOT_FILE = 'tabs-launch-notice.png'
const READY_MARK = 'launch-notice-ready.ok'

test('shot：開夥伴逾時通知對話框', {
  skip: (!fs.existsSync(defaultExe) && '先執行 npm run build') || (!shotCaptureSupported && '此平台不支援 --shot 截圖'),
  timeout: 120_000,
}, async () => {
  const out = e2eTmpDir('asn-launch-notice-')
  const r = await runShot(out, defaultExe, { me: { shotLaunchNotice: true }, timeoutMs: 60_000 })
  assert.equal(r.code, 0, r.log)
  assert.ok(r.files.includes(SHOT_FILE), `缺 ${SHOT_FILE}：${r.files.join(', ')}`)
  assert.ok(r.files.includes(READY_MARK), `前端未回報對話框就緒（缺 ${READY_MARK}）`)
  assertShotNotBlank(path.join(out, SHOT_FILE))
})
