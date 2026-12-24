import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sheetLoaded } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const LOCAL_OK = ['token-radius-group-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-shared-look-2105']

test('#5657 sheetLoaded 共用出口：真 link 與 style @import 算載入、media 屬性不擋', () => {
  assert.equal(sheetLoaded('pages/a.html', '<link rel="stylesheet" href="../parts/x.css">', 'parts/x.css'), true)
  assert.equal(sheetLoaded('pages/a.html', '<link rel="stylesheet" media="print" href="../parts/x.css">', 'parts/x.css'), true)
  assert.equal(sheetLoaded('pages/a.html', '<style>@import "../parts/x.css";</style>', 'parts/x.css'), true)
  assert.equal(sheetLoaded('pages/a.html', '<link rel="stylesheet" href="../parts/y.css">', 'parts/x.css'), false)
})

test('#5657 sheetLoaded 共用出口：假 link 與註釋裡的 @import 不算載入', () => {
  assert.equal(sheetLoaded('pages/a.html', '<!-- <link rel="stylesheet" href="../parts/x.css"> -->', 'parts/x.css'), false)
  assert.equal(sheetLoaded('pages/a.html', '<style>/* @import "../parts/x.css"; */</style>', 'parts/x.css'), false)
  assert.equal(sheetLoaded('pages/a.html', '<p>../parts/x.css</p>', 'parts/x.css'), false)
})

test('#5657 sheetLoaded 掃到的已遷 radius 守門走共用出口、本地定義不再存在', () => {
  const migrated = guardsImporting('sheetLoaded', 'token-radius-scan-2105')
  assert.ok(migrated.length >= 8, '從 token-radius-scan 匯入 sheetLoaded 的守門只掃到 ' + migrated.length + ' 支')
  assert.deepEqual(strayLocals('sheetLoaded', LOCAL_OK), [])
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bsheetLoaded\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 sheetLoaded')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('sheetLoaded'), name + ' 匯入清單要有裸名 sheetLoaded、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('sheetLoaded'), name + ' 的 BANNED_NAMES 那行要釘住 sheetLoaded')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('sheetLoaded'), name + ' 不得在匯入行之外綁定 sheetLoaded')
  }
})
