import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeInUiScan } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const bannedNamesPinned = (source, pinned) => (bannedNamesOf(source) ?? []).includes(pinned)

test('#5657 makeInUiScan 共用工廠：只略過已登記 vendor 檔，未登記的 vendor 檔仍要掃', () => {
  const inUiScan = makeInUiScan(['xterm.js', 'xterm.css'])
  assert.deepEqual(['vendor/xterm.js', 'vendor/xterm.css', 'vendor/evil.js', 'vendor/sub/xterm.js', 'vendorx/xterm.js', 'pages/vendor/xterm.js', 'Vendor/xterm.js', 'vendor//xterm.js', 'vendor.js', 'pages/mobile-page.css'].filter(inUiScan), ['vendor/evil.js', 'vendor/sub/xterm.js', 'vendorx/xterm.js', 'pages/vendor/xterm.js', 'Vendor/xterm.js', 'vendor//xterm.js', 'vendor.js', 'pages/mobile-page.css'])
  assert.equal(makeInUiScan([])('vendor/xterm.js'), true)
})

test('#5657 已遷守門走共用工廠建立 inUiScan、本地定義不再存在', () => {
  const migrated = [...tokenGuards()].filter(([, source]) => source.includes('makeInUiScan')).map(([name]) => name)
  assert.ok(migrated.length >= 1, `掃到 ${migrated.length} 支守門走共用 makeInUiScan，不該少於 1 支`)
  assert.deepEqual(strayLocals('inUiScan', migrated), [], '沒走共用工廠的守門不得再有本地 inUiScan')
  for (const [name, source] of tokenGuards()) {
    if (!name.startsWith('token-font-')) continue
    assert.ok(!/^const inUiScan = f =>/m.test(source), name + ' 不得再有本地 inUiScan 定義')
  }
  for (const name of migrated) {
    const source = tokenGuards().get(name)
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
