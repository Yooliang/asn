import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kitlessClassViolations } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
test('#5657 kitlessClassViolations 共用出口：與各守門原本地定義等價的判定', () => {
  const probe = [{ file: 'ui/x.js', text: 'asn-x' }]
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', probe, ['asn-x']), ['ui/x.js 用到 asn-x'])
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', probe, ['asn-x']), [])
  assert.deepEqual(kitlessClassViolations('', [{ file: 'ui/y.js', text: 'other' }], ['asn-x']), [])
  assert.deepEqual(kitlessClassViolations('', [{ file: 'ui/a.js', text: 'asn-x asn-y' }, { file: 'ui/b.js', text: 'asn-y' }], ['asn-x', 'asn-y']), ['ui/a.js 用到 asn-x', 'ui/a.js 用到 asn-y', 'ui/b.js 用到 asn-y'])
})
test('#5657 已遷十四支 spacing 守門走共用 kitlessClassViolations、不再自帶副本', () => {
  for (const rel of ['test/ui/token-spacing-about-panel-2105.test.mjs', 'test/ui/token-spacing-account-card-2105.test.mjs', 'test/ui/token-spacing-ask-box-2105.test.mjs', 'test/ui/token-spacing-chat-media-2105.test.mjs', 'test/ui/token-spacing-launch-stage-2105.test.mjs', 'test/ui/token-spacing-line-2105.test.mjs', 'test/ui/token-spacing-parts-2105.test.mjs', 'test/ui/token-spacing-relogin-drawer-2105.test.mjs', 'test/ui/token-spacing-skin-common-2105.test.mjs', 'test/ui/token-spacing-style-base-2105.test.mjs', 'test/ui/token-spacing-style-settings-2105.test.mjs', 'test/ui/token-spacing-style-shell-2105.test.mjs', 'test/ui/token-spacing-update-panel-2105.test.mjs', 'test/ui/token-spacing-voice-screen-2105.test.mjs']) {
    const lines = read(rel).split(/\r?\n/)
    const importLine = lines.find(line => /^import \{[^}]*\bkitlessClassViolations\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, rel + ' 要有一行真匯入從 spacing scan helper 匯入 kitlessClassViolations')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('kitlessClassViolations'), rel + ' 匯入清單要有裸名 kitlessClassViolations、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'kitlessClassViolations'"), rel + ' 的 BANNED_NAMES 那行要釘住 kitlessClassViolations')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('kitlessClassViolations'), rel + ' 不得在匯入行之外綁定 kitlessClassViolations')
  }
})
