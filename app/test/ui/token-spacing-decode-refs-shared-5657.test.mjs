import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeRefs } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 spacing decodeRefs 共用出口：與已遷守門原本地定義逐字等價（超集版）的解碼行為', () => {
  assert.equal(decodeRefs("atob('a2l0LmNzcw==')"), 'kit.css')
  assert.equal(decodeRefs('String.fromCharCode(107,105,116)'), 'kit')
  assert.equal(decodeRefs("['ki','t'].join('.')"), 'ki.t')
  assert.equal(decodeRefs("'ssc.tik'.split('').reverse().join('')"), 'kit.css')
  assert.equal(decodeRefs('&#107;&#x69;t&percnt;2e'), 'kit.')
  assert.equal(decodeRefs('\\u006b\\x69t'), 'kit')
  assert.equal(decodeRefs('%252e%252e'), '..')
  assert.equal(decodeRefs("ki' + 't.css"), 'kit.css')
  assert.equal(decodeRefs('kit.css'), 'kit.css')
  assert.equal(decodeRefs('100%'), '100%')
  assert.equal(decodeRefs('&quot;kit.css&quot;'), '"kit.css"')
  assert.equal(decodeRefs("&apos;kit.css&apos;"), "'kit.css'")
})

test('#5657 已遷十三支 spacing 守門走共用 decodeRefs、本地定義不再存在', () => {
  const migrated = ['token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-chat-media-2105', 'token-spacing-choice-card-2105', 'token-spacing-line-2105', 'token-spacing-mobile-page-2105', 'token-spacing-open-wait-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105']
  assert.equal(migrated.length, 13)
  assert.equal(new Set(migrated).size, migrated.length)
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeRefs\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 spacing scan helper 匯入 decodeRefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeRefs'), name + ' 匯入清單要有裸名 decodeRefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodeRefs'), name + ' 的 BANNED_NAMES 那行要釘住 decodeRefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodeRefs'), name + ' 不得在匯入行之外綁定 decodeRefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
