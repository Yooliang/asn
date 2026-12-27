import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeEntLoose, decodeHrefLoose, looseLinkHtml } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 looseLink 共用出口：命名與數字實體（含大寫 &#X）、%XX 都解，與 group 原本地版等價', () => {
  assert.equal(decodeEntLoose('a&period;b&sol;c&colon;d'), 'a.b/c:d')
  assert.equal(decodeEntLoose('&#x2e;&#X2F;&#58;'), './:')
  assert.equal(decodeHrefLoose('parts&sol;group&period;css%3Fx%3D1'), 'parts/group.css?x=1')
  assert.equal(decodeHrefLoose('%2e%2e%2fkit.css'), '../kit.css')
  assert.equal(decodeEntLoose('a&hyphen;b&amp;c&lt;d&gt;&quot;e&apos;'), 'a-b&c<d>"e\'')
  const helper = fs.readFileSync(path.join(here, '../helpers/token-radius-scan-2105.mjs'), 'utf8')
  assert.ok(splitLines(helper).includes('export const decodeEntLoose = value => decodeLooseEntities(value)'), 'decodeEntLoose 必須逐字走既有 decodeLooseEntities 出口、不另寫實體表')
})

test('#5657 looseLink 共用出口：link／base 只留 rel 與 href，alternate 拿掉、實體 href 解開重跳脫', () => {
  assert.equal(looseLinkHtml('<link rel="alternate stylesheet" href="parts/group.css" media="print">'), '<link rel="stylesheet" href="parts/group.css">')
  assert.equal(looseLinkHtml('<link rel="stylesheet" href="parts&sol;group&period;css">'), '<link rel="stylesheet" href="parts/group.css">')
  assert.equal(looseLinkHtml('<base href="../">'), '<base href="../">')
  assert.equal(looseLinkHtml('<BASE HREF="&period;&period;&sol;">'), '<base href="../">')
  assert.equal(looseLinkHtml('<base href="a&amp;b/">'), '<base href="a&amp;b/">')
  assert.equal(looseLinkHtml('<link rel="icon">'), '<link rel="icon">')
  assert.equal(looseLinkHtml('<p>不是 link</p>'), '<p>不是 link</p>')
})

test('#5657 radius looseLink 已遷守門走共用出口、本地定義不再存在', () => {
  const migrated = guardsImporting('looseLinkHtml', 'token-radius-scan-2105')
  assert.ok(migrated.length >= 2, `已遷守門至少 2 支，只掃到 ${migrated.length} 支`)
  for (const fn of ['decodeEntLoose', 'decodeHrefLoose', 'looseLinkHtml']) assert.deepEqual(strayLocals(fn), [], '守門不得自己寫一份 ' + fn + '，要走共用')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\blooseLinkHtml\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 looseLinkHtml')
    const imported = importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim())
    for (const fn of ['decodeEntLoose', 'decodeHrefLoose', 'looseLinkHtml']) assert.ok(imported.includes(fn), name + ' 匯入清單要有裸名 ' + fn + '、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    for (const fn of ['decodeEntLoose', 'decodeHrefLoose', 'looseLinkHtml']) assert.ok(banned.includes(fn), name + ' 的 BANNED_NAMES 那行要釘住 ' + fn)
    const rest = lines.filter(line => line !== importLine).join('\n')
    for (const fn of ['decodeEntLoose', 'decodeHrefLoose', 'looseLinkHtml']) assert.ok(!boundNames(lexJs(rest).tokens).has(fn), name + ' 不得在匯入行之外綁定 ' + fn)
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
