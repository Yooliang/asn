import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { radiusVarRefs, scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 radius radiusVarRefs 共用出口：圓角宣告引用的變數逐一列出，與原本地版等價', () => {
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius-1)}'), ['--radius-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--brand-radius)}'), ['--brand-radius'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--sp-2)}'), ['--sp-2'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--radius\\-1)}'), ['--radius-1'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:VAR( --brand-radius , 4px)}'), ['--brand-radius'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--a) var(--b)}'), ['--a', '--b'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:var(--a)var(--b)}'), ['--a', '--b'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:calc(1px+var(--a))}'), ['--a'])
  assert.deepEqual(radiusVarRefs('.a{border-radius:calc(1px-var(--a))}'), ['--a'])
  assert.equal(scanRadius('.a{border-radius:calc(1px)var(--radius-1)}').tokenUses, 1)
  assert.equal(scanRadius('.a{border-radius:calc(1px+var(--radius-1))}').tokenUses, 1)
})

test('#5657 radius radiusVarRefs 共用出口：像 var 的識別字與非圓角宣告不算引用', () => {
  assert.deepEqual(radiusVarRefs('.a{border-radius:xvar(--brand-radius)}'), [])
  assert.deepEqual(radiusVarRefs('.a{color:var(--brand-radius)}'), [])
  assert.deepEqual(radiusVarRefs('.a{border-radius:4px}'), [])
})

test('#5657 radius radiusVarRefs 已遷十九支守門走共用出口、本地定義不再存在', () => {
  const migrated = ['token-radius-launch-stage-2105', 'token-radius-mobile-css-2105', 'token-radius-voice-screen-2105', 'token-radius-style-settings-2105', 'token-radius-style-shell-2105', 'token-radius-group-2105', 'token-radius-kit-2105', 'token-radius-modern-2105', 'token-radius-shared-look-2105', 'token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-ask-box-2105', 'token-radius-chat-media-2105', 'token-radius-style-base-2105', 'token-radius-update-panel-2105', 'token-radius-line-2105', 'token-radius-mobile-page-2105', 'token-radius-parts-2105', 'token-radius-skin-common-2105']
  assert.equal(migrated.length, 19)
  assert.equal(new Set(migrated).size, migrated.length)
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bradiusVarRefs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 radiusVarRefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('radiusVarRefs'), name + ' 匯入清單要有裸名 radiusVarRefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('radiusVarRefs'), name + ' 的 BANNED_NAMES 那行要釘住 radiusVarRefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('radiusVarRefs'), name + ' 不得在匯入行之外綁定 radiusVarRefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
