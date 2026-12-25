import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { aliasScopeDefs, kitScopeDefs } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)
const migrated = (name, helper) => {
  const lines = splitLines(fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8'))
  const importLine = lines.find(line => new RegExp(`^import \\{[^}]*\\b${helper}\\b[^}]*\\} from '\\.\\./helpers/token-font-scan-2105\\.mjs'$`).test(line))
  assert.ok(importLine, name + ' 要有一行真匯入從 token-font-scan 匯入 ' + helper)
  assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes(helper), name + ' 匯入清單要有裸名 ' + helper + '、不准別名頂替')
  const banned = bannedNamesOf(lines.join('\n')) ?? []
  assert.ok(banned.includes(helper), name + ' 的 BANNED_NAMES 那行要釘住 ' + helper)
  const rest = lines.filter(line => line !== importLine).join('\n')
  assert.ok(!boundNames(lexJs(rest).tokens).has(helper), name + ' 不得在匯入行之外綁定 ' + helper)
}

test('#5657 kitScopeDefs 共用出口：頂層 :root／.m-body 各自挑 --fs 與 --sp，與原本地版等價', () => {
  assert.deepEqual(kitScopeDefs(':root{--fs-1:11px;--sp-1:4px}.m-body{--fs-1:12px}'), { root: { '--fs-1': '11px' }, mBody: { '--fs-1': '12px' }, spRoot: { '--sp-1': '4px' } })
  assert.deepEqual(kitScopeDefs(':root{--fs-1:11px;}:root{--fs-2:12px;}').root, { '--fs-1': '11px', '--fs-2': '12px' })
  assert.deepEqual(kitScopeDefs('.never{--fs-1:11px;--sp-1:4px}'), { root: {}, mBody: {}, spRoot: {} })
})

test('#5657 kitScopeDefs 共用出口：巢狀 @media 內的 :root 不算頂層，註解與字串內的假宣告不挑', () => {
  assert.deepEqual(kitScopeDefs('@media print{:root{--fs-1:11px;--sp-1:4px}}'), { root: {}, mBody: {}, spRoot: {} })
  assert.deepEqual(kitScopeDefs('/*:root{--fs-1:99px}*/:root{--fs-2:12px;content:"--fs-3:99px"}').root, { '--fs-2': '12px' })
})

test('#5657 aliasScopeDefs 共用出口：--asn-fs／--asn-fs-s 只挑頂層 :root／.m-body，與 parts 原本地版等價', () => {
  assert.deepEqual(aliasScopeDefs(':root{--asn-fs:var(--fs-2,12px);--asn-fs-s:var(--fs-1,11px)}.m-body{--asn-fs:var(--fs-2,12px)}'), { aliasRoot: { '--asn-fs': 'var(--fs-2,12px)', '--asn-fs-s': 'var(--fs-1,11px)' }, aliasMBody: { '--asn-fs': 'var(--fs-2,12px)' } })
  assert.deepEqual(aliasScopeDefs('.never{--asn-fs:var(--fs-2,12px)}'), { aliasRoot: {}, aliasMBody: {} })
  assert.deepEqual(aliasScopeDefs('@media print{:root{--asn-fs:var(--fs-2,12px)}.m-body{--asn-fs-s:var(--fs-1,11px)}}'), { aliasRoot: {}, aliasMBody: {} })
  assert.deepEqual(aliasScopeDefs('/*:root{--asn-fs:99px}*/:root{content:"--asn-fs-s:99px"}'), { aliasRoot: {}, aliasMBody: {} })
})

test('#5657 font kitScopeDefs 已遷二十支守門走共用出口、本地定義不再存在（group 走 token-font-page 自有實作不登記）', () => {
  for (const name of ['token-font-about-panel-2105', 'token-font-account-card-2105', 'token-font-aero-2105', 'token-font-ask-box-2105', 'token-font-chat-media-2105', 'token-font-choice-card-2105', 'token-font-launch-stage-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-modern-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-style-base-2105', 'token-font-style-settings-2105', 'token-font-style-shell-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105']) migrated(name, 'kitScopeDefs')
})

test('#5657 font aliasScopeDefs 已遷一支守門走共用出口、本地定義不再存在', () => {
  migrated('token-font-parts-2105', 'aliasScopeDefs')
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
