import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { kitScopeDefs } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 radius kitScopeDefs 共用出口：頂層 :root／.m-body 各自挑 --radius-1 與 --sp，與原本地版等價', () => {
  assert.deepEqual(kitScopeDefs(':root{--radius-1:4px;--sp-1:4px;--sp-5:24px}.m-body{--radius-1:8px}'), { root: { '--radius-1': '4px', '--sp-1': '4px', '--sp-5': '24px' }, mBody: { '--radius-1': '8px' } })
  assert.deepEqual(kitScopeDefs(':root{--radius-1:4px;}:root{--sp-2:8px;}').root, { '--radius-1': '4px', '--sp-2': '8px' })
  assert.deepEqual(kitScopeDefs('.never{--radius-1:4px;--sp-1:4px}'), { root: {}, mBody: {} })
  assert.deepEqual(kitScopeDefs(':root{--radius-2:9px;--sp-6:9px;--fs-1:11px}'), { root: {}, mBody: {} })
})

test('#5657 radius kitScopeDefs 共用出口：巢狀 @media 內的 :root 不算頂層，註解與字串內的假宣告不挑', () => {
  assert.deepEqual(kitScopeDefs('@media print{:root{--radius-1:4px;--sp-1:4px}}'), { root: {}, mBody: {} })
  assert.deepEqual(kitScopeDefs('/*:root{--radius-1:99px}*/:root{--sp-2:8px;content:"--radius-1:99px"}').root, { '--sp-2': '8px' })
  assert.deepEqual(kitScopeDefs('@property --radius-1{initial-value:4px}'), { root: {}, mBody: {} })
})

test('#5657 radius kitScopeDefs 已遷二十二支守門走共用出口、本地定義不再存在', () => {
  for (const name of ['token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-choice-card-2105', 'token-radius-style-shell-2105', 'token-radius-update-panel-2105', 'token-radius-voice-screen-2105', 'token-radius-shared-look-2105', 'token-radius-skin-common-2105', 'token-radius-modern-2105', 'token-radius-aero-2105', 'token-radius-ask-box-2105', 'token-radius-chat-media-2105', 'token-radius-group-2105', 'token-radius-kit-2105', 'token-radius-launch-stage-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-mobile-page-2105', 'token-radius-parts-2105', 'token-radius-relogin-drawer-2105', 'token-radius-style-base-2105', 'token-radius-style-settings-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bkitScopeDefs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 kitScopeDefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('kitScopeDefs'), name + ' 匯入清單要有裸名 kitScopeDefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('kitScopeDefs'), name + ' 的 BANNED_NAMES 那行要釘住 kitScopeDefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('kitScopeDefs'), name + ' 不得在匯入行之外綁定 kitScopeDefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
