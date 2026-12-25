import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeSheetLoadedLoose } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const stripRaw = html => html.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '').replace(/<(script|textarea|title|template|noscript|xmp|iframe|noembed|noframes|select|frameset)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\s\S]*?<\/\1(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|[\s\S]*$)/gi, '')
const sheetLoaded = makeSheetLoadedLoose(stripRaw)

test('#5657 sheetLoaded 強版共用工廠：base 相對 @import、entity 編碼 href、svg foreignObject 內 link 都算載入', () => {
  assert.equal(sheetLoaded('pages/chat/chat.html', '<base href="../../themes/base/"><style>@import "group.css"</style>', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded('pages/chat/chat.html', '<link rel="styleshee&#116;" href="../../themes/base/group&#X2E;css">', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded('pages/chat/chat.html', '<svg><foreignObject><link rel="stylesheet" href="../../themes/base/group.css"></foreignObject></svg>', 'themes/base/group.css'), true)
  assert.equal(sheetLoaded('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes//base/group.css">', 'themes/base/group.css'), true)
})

test('#5657 sheetLoaded 強版共用工廠：svg 內裸 link、註釋裡的 link、別的樣式表不算載入', () => {
  assert.equal(sheetLoaded('pages/chat/chat.html', '<svg><link rel="stylesheet" href="../../themes/base/group.css"></svg>', 'themes/base/group.css'), false)
  assert.equal(sheetLoaded('pages/chat/chat.html', '<!-- <link rel="stylesheet" href="../../themes/base/group.css"> -->', 'themes/base/group.css'), false)
  assert.equal(sheetLoaded('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/base/other.css">', 'themes/base/group.css'), false)
  assert.equal(sheetLoaded('pages/chat/chat.html', '<p>themes/base/group.css</p>', 'themes/base/group.css'), false)
})

test('#5657 已遷兩支 radius 守門走共用工廠建立 sheetLoaded、本地定義不再存在', () => {
  const migrated = ['token-radius-group-2105', 'token-radius-shared-look-2105']
  assert.equal(migrated.length, 2)
  assert.equal(new Set(migrated).size, migrated.length)
  const users = fs.readdirSync(here).filter(name => /^token-.*-2105\.test\.mjs$/.test(name) && fs.readFileSync(path.join(here, name), 'utf8').includes('makeSheetLoadedLoose')).map(name => name.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(users, [...migrated].sort(), '全樹用共用工廠的守門恰為登記兩支，新增遷移要同步登記')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeSheetLoadedLoose\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 makeSheetLoadedLoose')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeSheetLoadedLoose'), name + ' 匯入清單要有裸名 makeSheetLoadedLoose、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeSheetLoadedLoose'), name + ' 的 BANNED_NAMES 那行要釘住 makeSheetLoadedLoose')
    const creations = lines.filter(line => line === 'const sheetLoaded = makeSheetLoadedLoose(stripRaw)')
    assert.equal(creations.length, 1, name + ' 的 sheetLoaded 只能由共用工廠建立一次、傳入自家 stripRaw')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bmakeSheetLoadedLoose\b[^}]*\} from /.test(line)), name + ' 匯入行遮罩後仍要是程式碼、不准藏在字串或註解裡')
    assert.equal(maskedLines.filter(line => line === 'const sheetLoaded = makeSheetLoadedLoose(stripRaw)').length, 1, name + ' 建立行遮罩後仍要是程式碼、不准藏在樣板字串或區塊註解裡')
    assert.ok(!/\bglobalThis\s*\.\s*sheetLoaded\b/.test(lexJs(source).masked), name + ' 不得用 globalThis.sheetLoaded 綁回本地本體')
    const rest = lines.filter(line => line !== importLine && line !== creations[0]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeSheetLoadedLoose'), name + ' 不得在匯入行與建立行之外綁定 makeSheetLoadedLoose')
    assert.ok(!boundNames(lexJs(rest).tokens).has('sheetLoaded'), name + ' 不得在建立行之外綁定 sheetLoaded')
  }
})

test('#5657 遮罩對照：建立行藏進樣板字串或區塊註解時遮罩後不再是程式碼行', () => {
  const creation = 'const sheetLoaded = makeSheetLoadedLoose(stripRaw)'
  assert.equal(splitLines(lexJs(creation).masked).filter(line => line === creation).length, 1)
  assert.equal(splitLines(lexJs('const s = `\n' + creation + '\n`').masked).filter(line => line === creation).length, 0)
  assert.equal(splitLines(lexJs('/*\n' + creation + '\n*/').masked).filter(line => line === creation).length, 0)
  assert.ok(/\bglobalThis\s*\.\s*sheetLoaded\b/.test(lexJs('globalThis.sheetLoaded = evil').masked))
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
