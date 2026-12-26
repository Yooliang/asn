import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { topLevelOnly } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 topLevelOnly 共用出口：頂層規則保留、@media 與巢狀 at-rule 拿掉', () => {
  assert.equal(topLevelOnly('.a{border-radius:var(--radius-1);}'), '.a{border-radius:var(--radius-1);}')
  assert.equal(topLevelOnly('@media print{.a{border-radius:var(--radius-1);}}'), '')
  assert.equal(topLevelOnly('.a{x:1;}@media print{.b{y:2;}}.c{z:3;}'), '.a{x:1;}.c{z:3;}')
  assert.equal(topLevelOnly('@supports (display:grid){@media print{.a{x:1;}}}'), '')
})

test('#5657 topLevelOnly 已遷守門走共用出口、本地定義不再存在', () => {
  const usesShared = source => splitLines(source).some(line => /^import \{[^}]*\btopLevelOnly\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
  const migrated = [...new Set([...guardsImporting('topLevelOnly', 'token-radius-scan-2105'), ...[...tokenGuards()].filter(([, source]) => usesShared(source)).map(([guard]) => guard)])].sort()
  assert.ok(migrated.length >= 4, `已遷守門至少 4 支，只掃到 ${migrated.length} 支`)
  assert.deepEqual(strayLocals('topLevelOnly'), [], '守門不得自己寫一份 topLevelOnly，要走共用')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\btopLevelOnly\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 topLevelOnly')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('topLevelOnly'), name + ' 匯入清單要有裸名 topLevelOnly、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('topLevelOnly'), name + ' 的 BANNED_NAMES 那行要釘住 topLevelOnly')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('topLevelOnly'), name + ' 不得在匯入行之外綁定 topLevelOnly')
  }
})
