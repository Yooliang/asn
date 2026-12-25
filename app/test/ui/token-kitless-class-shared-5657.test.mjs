import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kitlessClassViolations } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 kitlessClassViolations 共用出口：與各守門原本地定義逐字等價的判定', () => {
  const probe = [{ file: 'ui/x.js', text: 'asn-x' }]
  assert.deepEqual(kitlessClassViolations('<!-- themes/base/kit.css -->', probe, ['asn-x']), ['ui/x.js 用到 asn-x'])
  assert.deepEqual(kitlessClassViolations('<!-- <link rel="stylesheet" href="../../themes/base/kit.css"> -->', probe, ['asn-x']), ['ui/x.js 用到 asn-x'])
  assert.deepEqual(kitlessClassViolations('<link href="../../themes/base/kit.css">', probe, ['asn-x']), ['ui/x.js 用到 asn-x'])
  assert.deepEqual(kitlessClassViolations('<link rel="stylesheet" href="../../themes/base/kit.css">', probe, ['asn-x']), [])
  assert.deepEqual(kitlessClassViolations('', [{ file: 'ui/y.js', text: 'other' }], ['asn-x']), [])
  assert.deepEqual(kitlessClassViolations('', [{ file: 'ui/a.js', text: 'asn-x asn-y' }, { file: 'ui/b.js', text: 'asn-y' }], ['asn-x', 'asn-y']), ['ui/a.js 用到 asn-x', 'ui/a.js 用到 asn-y', 'ui/b.js 用到 asn-y'])
})

test('#5657 已遷十七支 spacing 守門走共用 kitlessClassViolations、本地定義不再存在', () => {
  const migrated = ['token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-group-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-parts-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
  assert.equal(migrated.length, 17)
  assert.equal(new Set(migrated).size, migrated.length)
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line) && line.slice(line.indexOf('{') + 1, line.indexOf('}')).split(',').map(part => part.trim()).includes('kitlessClassViolations'))
    assert.ok(importLine, name + ' 要有一行真匯入以裸名從 spacing scan helper 匯入 kitlessClassViolations')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('kitlessClassViolations'), name + ' 的 BANNED_NAMES 那行要釘住 kitlessClassViolations')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('kitlessClassViolations'), name + ' 不得在匯入行之外綁定 kitlessClassViolations')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
