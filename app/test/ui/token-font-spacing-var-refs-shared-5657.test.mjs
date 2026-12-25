import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spacingVarRefs } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 spacingVarRefs 共用出口：只收間距宣告裡的 var 引用', () => {
  assert.deepEqual(spacingVarRefs('.a{margin:var(--sp-1);padding:var(--sp-3)}'), ['--sp-1', '--sp-3'])
  assert.deepEqual(spacingVarRefs('.a{margin:var(--brand,42px);padding:var(--sp-6,9px)}'), ['--brand', '--sp-6'])
  assert.deepEqual(spacingVarRefs('.a{color:var(--sp-1)}'), [])
  assert.deepEqual(spacingVarRefs('.a{margin:4px}'), [])
})

test('#5657 spacingVarRefs 已遷 font 守門走共用出口、本地定義不再存在', () => {
  const migrated = guardsImporting('spacingVarRefs', 'token-font-page-2105')
  assert.ok(migrated.length >= 2, `已遷守門至少 2 支，只掃到 ${migrated.length} 支`)
  assert.deepEqual(strayLocals('spacingVarRefs'), [], '守門不得自己寫一份 spacingVarRefs，要走共用')
  assert.deepEqual(strayLocals('varRefsOf'), [], '守門不得再自己寫 varRefsOf，要走共用 spacingVarRefs')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bspacingVarRefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 spacingVarRefs')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('spacingVarRefs'), name + ' 匯入清單要有裸名 spacingVarRefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('spacingVarRefs'), name + ' 的 BANNED_NAMES 那行要釘住 spacingVarRefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('spacingVarRefs'), name + ' 不得在匯入行之外綁定 spacingVarRefs')
    assert.ok(!boundNames(lexJs(rest).tokens).has('varRefsOf'), name + ' 不得再綁定 varRefsOf')
  }
})
