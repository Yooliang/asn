import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePct } from '../helpers/const-fold-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
test('#5657 decodePct 共用出口：與各守門原本地定義逐字等價的解碼行為', () => {
  assert.equal(decodePct('%2e%2e%2fkit%2ecss'), '../kit.css')
  assert.equal(decodePct('%41%62%63'), 'Abc')
  assert.equal(decodePct('%252e'), '%2e')
  assert.equal(decodePct('100%'), '100%')
  assert.equal(decodePct('%2'), '%2')
  assert.equal(decodePct('%zz'), '%zz')
  assert.equal(decodePct('kit.css'), 'kit.css')
})
test('#5657 已遷二十一支 spacing 守門走共用 decodePct、不再自帶副本', () => {
  for (const rel of ['test/ui/token-spacing-about-panel-2105.test.mjs', 'test/ui/token-spacing-account-card-2105.test.mjs', 'test/ui/token-spacing-aero-2105.test.mjs', 'test/ui/token-spacing-ask-box-2105.test.mjs', 'test/ui/token-spacing-chat-media-2105.test.mjs', 'test/ui/token-spacing-choice-card-2105.test.mjs', 'test/ui/token-spacing-group-2105.test.mjs', 'test/ui/token-spacing-kit-2105.test.mjs', 'test/ui/token-spacing-launch-stage-2105.test.mjs', 'test/ui/token-spacing-line-2105.test.mjs', 'test/ui/token-spacing-mobile-css-2105.test.mjs', 'test/ui/token-spacing-mobile-page-2105.test.mjs', 'test/ui/token-spacing-modern-2105.test.mjs', 'test/ui/token-spacing-open-wait-2105.test.mjs', 'test/ui/token-spacing-relogin-drawer-2105.test.mjs', 'test/ui/token-spacing-shared-look-2105.test.mjs', 'test/ui/token-spacing-skin-common-2105.test.mjs', 'test/ui/token-spacing-style-base-2105.test.mjs', 'test/ui/token-spacing-style-settings-2105.test.mjs', 'test/ui/token-spacing-style-shell-2105.test.mjs', 'test/ui/token-spacing-voice-screen-2105.test.mjs']) {
    const source = read(rel)
    assert.ok(source.includes("import { decodePct } from '../helpers/const-fold-2105.mjs'"), rel)
    assert.ok(!source.includes('const decodePct ='), rel)
  }
})
