import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeIndirectDefs } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)
const indirectDefs = makeIndirectDefs(['--att-r', '--usage-rb', '--usage-pop-r'])

test('#5657 makeIndirectDefs 共用工廠：真定義與 @property initial-value 都抓，與原本地版等價', () => {
  assert.deepEqual(indirectDefs('.a{--att-r:14px;--usage-rb:999px}'), ['--att-r:14px', '--usage-rb:999px'])
  assert.deepEqual(indirectDefs('@property --att-r{initial-value:4px}'), ['--att-r:4px'])
  assert.deepEqual(indirectDefs('@propert\\79 --usage-rb{initial-value:4px}'), ['--usage-rb:4px'])
})

test('#5657 makeIndirectDefs 共用工廠：註解與字串內的假定義、清單外名稱不抓', () => {
  assert.deepEqual(indirectDefs('/* --att-r:9px */ .a{color:red}'), [])
  assert.deepEqual(indirectDefs('.a{content:"--att-r:9px"}'), [])
  assert.deepEqual(indirectDefs('.a{--btn-radius:9px}'), [])
  assert.deepEqual(indirectDefs('.a{--att-rx:9px}'), [])
})

test('#5657 makeIndirectDefs 已遷兩支守門走共用出口、本地判定不再存在', () => {
  const migrated = ['token-radius-line-2105', 'token-radius-modern-2105']
  assert.equal(migrated.length, 2)
  assert.equal(new Set(migrated).size, migrated.length)
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeIndirectDefs\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-spacing-relogin-drawer-scan 匯入 makeIndirectDefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeIndirectDefs'), name + ' 匯入清單要有裸名 makeIndirectDefs、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeIndirectDefs'"), name + ' 的 BANNED_NAMES 那行要釘住 makeIndirectDefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeIndirectDefs'), name + ' 不得在匯入行之外綁定 makeIndirectDefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
