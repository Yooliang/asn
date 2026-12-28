import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeIndirectDefs } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const LOCAL_OK = []
const PINNED = {
  'token-radius-line-2105': "const indirectDefs = makeIndirectDefs(['--att-r', '--usage-rb', '--usage-pop-r'])",
  'token-radius-modern-2105': "const indirectDefs = makeIndirectDefs(['--att-r', '--usage-rb', '--usage-pop-r'])",
  'token-radius-skin-common-2105': "const indirectDefs = makeIndirectDefs(['--btn-radius'], ';{}>')",
}
const factoryLineOf = source => splitLines(source).find(line => /^const indirectDefs = makeIndirectDefs\(\[(?:'--[\w-]+', )*'--[\w-]+'\](?:, '[^'\\]+')?\)$/.test(line))

test('#5657 radius indirectDefs 共用工廠：名稱與邊界照傳入，不放寬', () => {
  const defs = makeIndirectDefs(['--att-r', '--usage-rb', '--usage-pop-r'])
  assert.deepEqual(defs(':root{--att-r:14px;--usage-rb:999px}'), ['--att-r:14px', '--usage-rb:999px'])
  assert.deepEqual(defs('@property --att-r{initial-value:4px}'), ['--att-r:4px'])
  assert.deepEqual(defs('/* --att-r:1px */ .x{content:"--usage-rb:2px"}'), [])
  assert.deepEqual(defs(':root{--att-rx:1px;--usage-r:2px}'), [])
  assert.deepEqual(defs('.x>--att-r:1px'), [])
  const btn = makeIndirectDefs(['--btn-radius'], ';{}>')
  assert.deepEqual(btn('.x>--btn-radius:10px'), ['--btn-radius:10px'])
  assert.deepEqual(btn('@property --btn-radius{initial-value:4px}'), ['--btn-radius:4px'])
  assert.deepEqual(btn(':root{--att-r:1px}'), [])
})

test('#5657 已遷 radius 守門走共用 makeIndirectDefs、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const migrated = guardsImporting('makeIndirectDefs', 'token-radius-scan-2105')
  assert.ok(migrated.length >= 3, `只掃到 ${migrated.length} 支走共用 makeIndirectDefs 的 radius 守門，至少要三支`)
  assert.deepEqual(strayLocals('makeIndirectDefs', LOCAL_OK), [], '守門不得自己定義 makeIndirectDefs')
  assert.deepEqual(strayLocals('indirectDefs', [...migrated, ...LOCAL_OK]), [], '沒匯入共用 makeIndirectDefs 卻自己綁定 indirectDefs：改回本地定義，或新守門沒接共用工廠')
  assert.deepEqual(Object.keys(PINNED).filter(name => !migrated.includes(name)), [], '釘住工廠行的守門不再走共用 makeIndirectDefs')
  const factoryLines = Object.fromEntries(migrated.map(name => [name, PINNED[name] ?? factoryLineOf(fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8'))]))
  for (const name of migrated) {
    assert.ok(factoryLines[name], name + ' 要有一行 indirectDefs 工廠行，名稱與邊界參數都是字面字串')
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeIndirectDefs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 radius scan helper 匯入 makeIndirectDefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeIndirectDefs'), name + ' 匯入清單要有裸名 makeIndirectDefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeIndirectDefs'), name + ' 的 BANNED_NAMES 那行要釘住 makeIndirectDefs')
    assert.deepEqual(lines.filter(line => line.startsWith('const indirectDefs =')), [factoryLines[name]], name + ' 的 indirectDefs 工廠行要逐字釘住名稱與邊界參數')
    assert.ok(splitLines(lexJs(source).masked).includes(factoryLines[name].replace(/'[^']*'/g, m => "'" + ' '.repeat(m.length - 2) + "'")), name + ' 工廠行遮罩後仍是程式碼、不准藏註解或字串')
    const rest = lines.filter(line => line !== importLine && line !== factoryLines[name]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeIndirectDefs'), name + ' 不得在匯入行之外綁定 makeIndirectDefs')
    assert.ok(!boundNames(lexJs(rest).tokens).has('indirectDefs'), name + ' 不得在工廠行之外綁定 indirectDefs')
  }
})
