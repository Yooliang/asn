import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePct } from '../helpers/const-fold-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 decodePct 共用出口：單次 %XX 解碼，與原本地版等價', () => {
  assert.equal(decodePct('%2e%2e%2fkit%2ecss'), '../kit.css')
  assert.equal(decodePct('%41%62%63'), 'Abc')
  assert.equal(decodePct('%252e'), '%2e')
  assert.equal(decodePct('100%'), '100%')
  assert.equal(decodePct('%2'), '%2')
  assert.equal(decodePct('%zz'), '%zz')
  assert.equal(decodePct('kit.css'), 'kit.css')
})

test('#5657 decodePct radius 探針切行吃 CRLF：Windows 下匯入行不帶 \\r、比得到', () => {
  const lines = splitLines("import { decodePct } from '../helpers/const-fold-2105.mjs'\r\nconst x = 1\r\n")
  assert.deepEqual(lines, ["import { decodePct } from '../helpers/const-fold-2105.mjs'", 'const x = 1', ''])
})

test('#5657 已遷十七支 radius 守門走共用 decodePct、本地定義不再存在', () => {
  const migrated = ['token-radius-aero-2105', 'token-radius-choice-card-2105', 'token-radius-kit-2105', 'token-radius-account-card-2105', 'token-radius-relogin-drawer-2105', 'token-radius-style-shell-2105', 'token-radius-about-panel-2105', 'token-radius-modern-2105', 'token-radius-voice-screen-2105', 'token-radius-chat-media-2105', 'token-radius-launch-stage-2105', 'token-radius-mobile-page-2105', 'token-radius-parts-2105', 'token-radius-style-base-2105', 'token-radius-update-panel-2105', 'token-radius-style-settings-2105', 'token-radius-skin-common-2105']
  assert.equal(migrated.length, 17)
  assert.equal(new Set(migrated).size, migrated.length)
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => line === "import { decodePct } from '../helpers/const-fold-2105.mjs'")
    assert.ok(importLine, name + ' 要有一行真匯入從 const-fold 匯入 decodePct')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodePct'), name + ' 的 BANNED_NAMES 那行要釘住 decodePct')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodePct'), name + ' 不得在匯入行之外綁定 decodePct')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
