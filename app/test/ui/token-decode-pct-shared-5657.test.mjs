import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePct } from '../helpers/const-fold-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 decodePct 共用出口：與各守門原本地定義逐字等價的解碼行為', () => {
  assert.equal(decodePct('%2e%2e%2fkit%2ecss'), '../kit.css')
  assert.equal(decodePct('%41%62%63'), 'Abc')
  assert.equal(decodePct('%252e'), '%2e')
  assert.equal(decodePct('100%'), '100%')
  assert.equal(decodePct('%2'), '%2')
  assert.equal(decodePct('%zz'), '%zz')
  assert.equal(decodePct('kit.css'), 'kit.css')
})

test('#5657 decodePct 探針切行吃 CRLF：Windows 下匯入行不帶 \\r、比得到', () => {
  const lines = splitLines("import { decodePct } from '../helpers/const-fold-2105.mjs'\r\nconst x = 1\r\n")
  assert.deepEqual(lines, ["import { decodePct } from '../helpers/const-fold-2105.mjs'", 'const x = 1', ''])
})

test('#5657 已遷守門走共用 decodePct、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const migrated = guardsImporting('decodePct', 'const-fold-2105')
  assert.deepEqual(strayLocals('decodePct'), [], '沒走共用 decodePct、自己又寫一份：改回本地定義，或新守門沒接共用出口')
  assert.ok(migrated.length >= 40, `只掃到 ${migrated.length} 支匯入 decodePct 的守門，至少要 40 支`)
  for (const guard of migrated) {
    const source = fs.readFileSync(path.join(here, guard + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => line === "import { decodePct } from '../helpers/const-fold-2105.mjs'")
    assert.ok(importLine, guard + ' 要有一行真匯入從 const-fold 匯入 decodePct')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodePct'), guard + ' 的 BANNED_NAMES 那行要釘住 decodePct')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodePct'), guard + ' 不得在匯入行之外綁定 decodePct')
    assert.ok(!boundNames(lexJs(rest).tokens).has('percentDecode'), guard + ' 不得再綁定本地 percentDecode')
  }
})
