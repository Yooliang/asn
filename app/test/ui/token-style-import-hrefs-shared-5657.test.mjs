import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { styleImportHrefs } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 styleImportHrefs 共用出口：挑 style 內 @import 的 url 與字串形，與原本地版等價', () => {
  assert.deepEqual(styleImportHrefs('<style>@import url("a.css");@import \'b.css\';</style>'), ['a.css', 'b.css'])
  assert.deepEqual(styleImportHrefs('<style>@import url( c.css )</style>'), ['c.css'])
  assert.deepEqual(styleImportHrefs(String.raw`<style>@\69 mport 'e.css';</style>`), ['e.css'])
  assert.deepEqual(styleImportHrefs('<style>.a{color:red}@import "late.css"</style>'), ['late.css'])
})

test('#5657 styleImportHrefs 共用出口：註解、script 與 CSS 註解內的假 @import 不挑', () => {
  assert.deepEqual(styleImportHrefs('<!--<style>@import "x.css"</style>--><style>@import url(d.css)</style>'), ['d.css'])
  assert.deepEqual(styleImportHrefs('<script><style>@import "x.css"</style></script><style>/*@import "y.css"*/@import "f.css"</style>'), ['f.css'])
  assert.deepEqual(styleImportHrefs('<p>@import "no.css"</p>'), [])
  assert.deepEqual(styleImportHrefs('<svg><style><![CDATA[@import "cdata.css";]]></style></svg>'), ['cdata.css'], 'CDATA 包住的 style @import 要挑得到，group／shared-look 原本地版有這一形')
  assert.deepEqual(styleImportHrefs('<![CDATA[<style>@import "x.css"</style>]]><style>@import "d.css"</style>'), ['d.css'], 'CDATA 內整段 style 是假的，不挑')
  assert.deepEqual(styleImportHrefs('<plaintext><style>@import "x.css"</style>'), [], 'plaintext 之後的 style 是假的，不挑')
  assert.deepEqual(styleImportHrefs('<style-x>@import "x.css"</style-x>'), [], 'style-x 不是 style，不挑')
  assert.deepEqual(styleImportHrefs('<style>@\u0001import "x.css";</style>'), [], '@ 與 import 之間夾控制字元不是匯入，不挑')
  assert.deepEqual(styleImportHrefs('<select><style>@import "x.css"</style></select><style>@import "d.css"</style>'), ['d.css'], 'select 內的 style 是假的，不挑')
})

test('#5657 styleImportHrefs 已遷十支守門走共用出口、本地定義不再存在', () => {
  for (const name of ['token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-chat-media-2105', 'token-radius-mobile-page-2105', 'token-radius-update-panel-2105', 'token-radius-style-base-2105', 'token-radius-group-2105', 'token-radius-shared-look-2105', 'token-radius-parts-2105', 'token-radius-skin-common-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bstyleImportHrefs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 styleImportHrefs')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('styleImportHrefs'), name + ' 的 BANNED_NAMES 那行要釘住 styleImportHrefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('styleImportHrefs'), name + ' 不得在匯入行之外綁定 styleImportHrefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
