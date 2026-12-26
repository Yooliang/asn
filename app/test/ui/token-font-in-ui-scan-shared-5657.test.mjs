import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inUiScan } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const LOCAL_OK = ['token-font-mobile-page-2105']

test('#5657 inUiScan 共用出口：只略過 vendor/ 前綴，與原本地版等價', () => {
  assert.deepEqual(['vendor/xterm.js', 'vendor/xterm.css', 'vendor/evil.js', 'vendor/sub/evil.js', 'vendorx/evil.js', 'pages/vendor/evil.js', 'Vendor/evil.js', 'vendor//evil.js', 'vendor.js', 'pages/aero.css'].filter(inUiScan), ['vendorx/evil.js', 'pages/vendor/evil.js', 'Vendor/evil.js', 'vendor.js', 'pages/aero.css'])
})

test('#5657 已遷 font 守門走共用 inUiScan、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const names = guardsImporting('inUiScan', 'token-font-page-2105')
  assert.deepEqual(strayLocals('inUiScan', LOCAL_OK), [], '沒走共用 inUiScan、也不在 LOCAL_OK 裡：改回本地定義，或新守門沒接共用出口')
  assert.ok(names.length >= 4, `只掃到 ${names.length} 支匯入 inUiScan 的守門，至少要 4 支`)
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\binUiScan\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 inUiScan')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('inUiScan'), name + ' 匯入清單要有裸名 inUiScan、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('inUiScan'), name + ' 的 BANNED_NAMES 那行要釘住 inUiScan')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('inUiScan'), name + ' 不得在匯入行之外綁定 inUiScan')
  }
})
