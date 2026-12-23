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

test('#5657 decodePct 共用出口：與各守門原本地定義逐字等價的解碼行為', () => {
  assert.equal(decodePct('%2e%2e%2fkit%2ecss'), '../kit.css')
  assert.equal(decodePct('%41%62%63'), 'Abc')
  assert.equal(decodePct('%252e'), '%2e')
  assert.equal(decodePct('100%'), '100%')
  assert.equal(decodePct('%2'), '%2')
  assert.equal(decodePct('%zz'), '%zz')
  assert.equal(decodePct('kit.css'), 'kit.css')
})

test('#5657 decodePct 探針切行吃 CRLF：Windows 下匯入行不帶 \\r、比得到', () => {
  const lines = splitLines("import { decodePct } from '../helpers/const-fold-2105.mjs'\r\nconst x = 1\r\n")
  assert.deepEqual(lines, ["import { decodePct } from '../helpers/const-fold-2105.mjs'", 'const x = 1', ''])
})

test('#5657 已遷二十三支守門（二十二支 spacing＋font modern）走共用 decodePct、本地定義不再存在', () => {
  const migrated = ['token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-choice-card-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-mobile-page-2105', 'token-spacing-modern-2105', 'token-spacing-open-wait-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105', 'token-font-modern-2105']
  assert.equal(migrated.length, 23)
  assert.equal(new Set(migrated).size, migrated.length)
  for (const guard of migrated) {
    const source = fs.readFileSync(path.join(here, guard + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => line === "import { decodePct } from '../helpers/const-fold-2105.mjs'")
    assert.ok(importLine, guard + ' 要有一行真匯入從 const-fold 匯入 decodePct')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodePct'), guard + ' 的 BANNED_NAMES 那行要釘住 decodePct')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodePct'), guard + ' 不得在匯入行之外綁定 decodePct')
    if (guard === 'token-font-modern-2105') assert.ok(!boundNames(lexJs(rest).tokens).has('percentDecode'), guard + ' 不得再綁定本地 percentDecode')
  }
})
