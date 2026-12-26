import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeRefs } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)
const LOCAL_OK = ['token-radius-about-panel-2105', 'token-radius-launch-stage-2105', 'token-radius-modern-2105', 'token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-radius-voice-screen-2105', 'token-spacing-about-panel-2105', 'token-spacing-ask-box-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']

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

test('#5657 已遷 spacing 守門走共用 decodeRefs、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const migrated = guardsImporting('decodeRefs', 'token-spacing-relogin-drawer-scan-2105')
  assert.deepEqual(strayLocals('decodeRefs', LOCAL_OK), [], '沒走共用 decodeRefs、也不在 LOCAL_OK 裡：改回本地定義，或新守門沒接共用出口')
  assert.ok(migrated.length >= 16, `只掃到 ${migrated.length} 支匯入 decodeRefs 的守門，至少要 16 支`)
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
