import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fontVarRefs } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 fontVarRefs 共用出口：與各守門原本地定義逐字等價的引用判定', () => {
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs-2)}'), ['--fs-2'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--brand-size)}'), ['--brand-size'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs\\-3)}'), ['--fs-3'])
  assert.deepEqual(fontVarRefs('.a{font-size:xvar(--brand-size)}'), [])
  assert.deepEqual(fontVarRefs('.a{color:red}'), [])
})

test('#5657 已遷十九支 font 守門走共用 fontVarRefs、本地定義不再存在', () => {
  const names = ['token-font-about-panel-2105', 'token-font-account-card-2105', 'token-font-aero-2105', 'token-font-ask-box-2105', 'token-font-chat-media-2105', 'token-font-choice-card-2105', 'token-font-group-2105', 'token-font-launch-stage-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-modern-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-style-base-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105']
  assert.equal(names.length, 19)
  assert.equal(new Set(names).size, names.length)
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bfontVarRefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 fontVarRefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('fontVarRefs'), name + ' 匯入清單要有裸名 fontVarRefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('fontVarRefs'), name + ' 的 BANNED_NAMES 那行要釘住 fontVarRefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('fontVarRefs'), name + ' 不得在匯入行之外綁定 fontVarRefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
