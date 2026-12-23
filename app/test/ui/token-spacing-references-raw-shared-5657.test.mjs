import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeRawReferencesSheet } from '../helpers/sheet-live-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { decodePct } from '../helpers/const-fold-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const decodeRefs = text => text.replaceAll('%2d', '-')
const referencesMobilePage = makeRawReferencesSheet(decodeRefs, decodePct, 'mobile-page.css', 'themes/base/mobile-page.css')

test('#5657 makeRawReferencesSheet 共用工廠：真引用、傳入的 decodeRefs 解碼後引用、media／disabled 剝除後 sheetLive 都算', () => {
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/mobile-page.css">'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/mobile%2dpage.css">'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', '<style>@import "../../themes/base/MOBILE-PAGE.CSS";</style>'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../themes/base/mobile-page%2ecss">'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', "<p>'mobile-page' + '.css'</p>"), true)
})

test('#5657 makeRawReferencesSheet 共用工廠：單變體不拆註解、別的樣式表與 sheet 名的點被跳脫、不誤判', () => {
  assert.equal(referencesMobilePage('pages/list/list.html', 'mobile-<!--x-->page.css'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/mobile.css">'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<p>mobile-pageXcss</p>'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<p>mobile-page</p>'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../themes/base/other%2ecss">'), false)
})

test('#5657 已遷三支 spacing 守門走共用工廠建立 references、本地定義不再存在', () => {
  const migrated = [
    ['token-spacing-mobile-page-2105', "const referencesMobilePage = makeRawReferencesSheet(decodeRefs, decodePct, 'mobile-page.css', 'themes/base/mobile-page.css')", 'referencesMobilePage'],
    ['token-spacing-account-card-2105', "const referencesAccountCard = makeRawReferencesSheet(decodeRefs, decodePct, 'account-card.css', 'parts/account-card.css')", 'referencesAccountCard'],
    ['token-spacing-line-2105', "const referencesLine = makeRawReferencesSheet(decodeRefs, decodePct, 'line.css', 'themes/line/line.css')", 'referencesLine'],
  ]
  assert.equal(migrated.length, 3)
  assert.equal(new Set(migrated.map(([name]) => name)).size, migrated.length)
  const users = fs.readdirSync(here).filter(name => /^token-spacing-.*-2105\.test\.mjs$/.test(name) && fs.readFileSync(path.join(here, name), 'utf8').includes('makeRawReferencesSheet')).map(name => name.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(users, migrated.map(([name]) => name).sort(), '用共用工廠的 spacing 守門恰為登記三支，新增遷移要同步登記')
  for (const [name, creation, fn] of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeRawReferencesSheet\b[^}]*\} from '\.\.\/helpers\/sheet-live-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 sheet-live-2105 匯入 makeRawReferencesSheet')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeRawReferencesSheet'), name + ' 匯入清單要有裸名 makeRawReferencesSheet、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeRawReferencesSheet'"), name + ' 的 BANNED_NAMES 那行要釘住 makeRawReferencesSheet')
    const creations = lines.filter(line => line === creation)
    assert.equal(creations.length, 1, name + ' 的 ' + fn + ' 只能由共用工廠建立一次、傳入自家 decodeRefs／decodePct 與 sheet 名／路徑')
    const rest = lines.filter(line => line !== importLine && line !== creations[0]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeRawReferencesSheet'), name + ' 不得在匯入行與建立行之外綁定 makeRawReferencesSheet')
    assert.ok(!boundNames(lexJs(rest).tokens).has(fn), name + ' 不得在建立行之外綁定 ' + fn)
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
