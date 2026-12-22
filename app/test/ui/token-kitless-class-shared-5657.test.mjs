import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kitlessClassViolations } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
test('#5657 kitlessClassViolations 共用出口：與各守門原本地定義逐字等價的判定', () => {
  const probe = [{ file: 'ui/x.js', text: 'asn-x' }]
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', probe, ['asn-x']), ['ui/x.js 用到 asn-x'])
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', probe, ['asn-x']), [])
  assert.deepEqual(kitlessClassViolations('', [{ file: 'ui/y.js', text: 'other' }], ['asn-x']), [])
})
test('#5657 已遷十一支 spacing 守門走共用 kitlessClassViolations、不再自帶副本', () => {
  for (const rel of ['test/ui/token-spacing-about-panel-2105.test.mjs', 'test/ui/token-spacing-account-card-2105.test.mjs', 'test/ui/token-spacing-ask-box-2105.test.mjs', 'test/ui/token-spacing-relogin-drawer-2105.test.mjs', 'test/ui/token-spacing-skin-common-2105.test.mjs', 'test/ui/token-spacing-style-base-2105.test.mjs', 'test/ui/token-spacing-chat-media-2105.test.mjs', 'test/ui/token-spacing-launch-stage-2105.test.mjs', 'test/ui/token-spacing-line-2105.test.mjs', 'test/ui/token-spacing-update-panel-2105.test.mjs', 'test/ui/token-spacing-voice-screen-2105.test.mjs']) {
    const source = read(rel)
    assert.ok(source.includes('kitlessClassViolations') && source.includes("from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'"), rel)
    assert.ok(!source.includes('const kitlessClassViolations ='), rel)
  }
})
