import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeInUiScan } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const migrated = ['token-font-mobile-page-2105']
const bannedNamesPinned = (source, pinned) => {
  const lines = splitLines(source)
  const maskedLines = splitLines(lexJs(source).masked)
  const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
  if (bannedLines.length !== 1) return false
  const bannedAt = bannedLines[0][1]
  if (!/^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/.test(maskedLines[bannedAt])) return false
  const rawNames = [...lines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
  const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
  return rawNames.length === maskedNames.length && rawNames.includes(pinned) && maskedNames[rawNames.indexOf(pinned)].trim() === ''
}

test('#5657 makeInUiScan 共用工廠：只略過已登記 vendor 檔，未登記的 vendor 檔仍要掃', () => {
  const inUiScan = makeInUiScan(['xterm.js', 'xterm.css'])
  assert.deepEqual(['vendor/xterm.js', 'vendor/xterm.css', 'vendor/evil.js', 'vendor/sub/xterm.js', 'vendorx/xterm.js', 'pages/vendor/xterm.js', 'Vendor/xterm.js', 'vendor//xterm.js', 'vendor.js', 'pages/mobile-page.css'].filter(inUiScan), ['vendor/evil.js', 'vendor/sub/xterm.js', 'vendorx/xterm.js', 'pages/vendor/xterm.js', 'Vendor/xterm.js', 'vendor//xterm.js', 'vendor.js', 'pages/mobile-page.css'])
  assert.equal(makeInUiScan([])('vendor/xterm.js'), true)
})

test('#5657 已遷一支 font 守門走共用工廠建立 inUiScan、本地定義不再存在', () => {
  assert.equal(migrated.length, 1)
  assert.equal(new Set(migrated).size, migrated.length)
  const fontGuards = fs.readdirSync(here).filter(name => /^token-font-.*-2105\.test\.mjs$/.test(name))
  const users = fontGuards.filter(name => fs.readFileSync(path.join(here, name), 'utf8').includes('makeInUiScan')).map(name => name.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(users, [...migrated].sort(), '用共用工廠的 font 守門恰為登記一支，新增遷移要同步登記')
  for (const name of fontGuards) {
    const source = fs.readFileSync(path.join(here, name), 'utf8')
    assert.ok(!/^const inUiScan = f =>/m.test(source), name + ' 不得再有本地 inUiScan 定義')
  }
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeInUiScan\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 makeInUiScan')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeInUiScan'), name + ' 匯入清單要有裸名 makeInUiScan、不准別名頂替')
    assert.ok(bannedNamesPinned(source, 'makeInUiScan'), name + ' 的 BANNED_NAMES 陣列裡要真釘住 makeInUiScan、同一行第二宣告或尾註假釘不算')
    const creations = lines.filter(line => line === 'const inUiScan = makeInUiScan(VENDOR_FILES)')
    assert.equal(creations.length, 1, name + ' 的 inUiScan 只能由共用工廠建立一次、傳入自家 VENDOR_FILES')
    const rest = lines.filter(line => line !== importLine && line !== creations[0]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeInUiScan'), name + ' 不得在匯入行與建立行之外綁定 makeInUiScan')
    assert.ok(!boundNames(lexJs(rest).tokens).has('inUiScan'), name + ' 不得在建立行之外綁定 inUiScan')
  }
})

test('#5657 BANNED_NAMES 釘名只認陣列真字串：同一行第二個宣告不算釘住', () => {
  assert.equal(bannedNamesPinned("const BANNED_NAMES = Object.freeze(['scan', 'makeInUiScan'])", 'makeInUiScan'), true)
  assert.equal(bannedNamesPinned("const BANNED_NAMES = Object.freeze(['scan']), pin = Object.freeze(['makeInUiScan'])", 'makeInUiScan'), false)
  assert.equal(bannedNamesPinned("const BANNED_NAMES = ['scan'] // 'makeInUiScan'", 'makeInUiScan'), false)
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
