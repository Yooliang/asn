import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 makeImportViolations 共用出口：與四支 font 及 radius launch-stage／spacing style-settings 原本地定義等價、嚴格變體 ownDefs 判定不弱化', () => {
  const exact = "import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"
  const check = makeImportViolations([exact], ['boundNames', 'makeImportViolations'])
  assert.deepEqual(check(exact + '\nconst x = 1\n'), [])
  assert.deepEqual(check('const x = 1\n'), ['missing exact import: ' + exact])
  assert.deepEqual(check(exact + '\nconst boundNames = () => {}\n'), ['local redefinition: boundNames'])
  assert.deepEqual(check(exact + '\r\nconst makeImportViolations = () => {}\r\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(check('// ' + exact + '\n'), ['missing exact import: ' + exact])
  assert.deepEqual(check(exact + '\nconst f = makeImportViolations => makeImportViolations\n'), ['local redefinition: makeImportViolations'])
  const own = makeImportViolations([exact], ['referencesStyleSettings'], { referencesStyleSettings: 'const referencesStyleSettings = (page, html) =>' })
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\n'), [])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst referencesStyleSettings = evil\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = evil\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\nreferencesStyleSettings = evil\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst f = referencesStyleSettings => referencesStyleSettings\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst f = () => { const referencesStyleSettings = evil }\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\n++referencesStyleSettings\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(own(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst s = `\nconst referencesStyleSettings = (page, html) => x\n`\n'), ['local redefinition: referencesStyleSettings'])
})

test('#5657 已遷四支 font 與 radius launch-stage／spacing style-settings 守門走共用 makeImportViolations、本地定義不再存在', () => {
  const ownDefsGuards = new Set(['token-spacing-style-settings-2105'])
  for (const name of ['token-font-chat-media-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-update-panel-2105', 'token-radius-launch-stage-2105', 'token-spacing-style-settings-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard helper 匯入 makeImportViolations')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeImportViolations'), name + ' 匯入清單要有裸名 makeImportViolations、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeImportViolations'"), name + ' 的 BANNED_NAMES 那行要釘住 makeImportViolations')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeImportViolations'), name + ' 不得在匯入行之外綁定 makeImportViolations')
    const factoryLine = ownDefsGuards.has(name)
      ? 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS)'
      : 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES)'
    assert.equal(lines.filter(line => line === factoryLine).length, 1, name + ' 工廠定義恰為逐字釘住的那一行、不准多帶參數偷豁免')
    const restWithoutFactory = lines.filter(line => line !== importLine && line !== factoryLine).join('\n')
    assert.ok(!boundNames(lexJs(restWithoutFactory).tokens).has('importViolations'), name + ' 不得在工廠行之外綁定 importViolations')
    assert.ok(!lines.some(line => line.startsWith('const importViolations =') && line !== factoryLine), name + ' 不得有本地 importViolations 本體或改過參數的工廠行')
  }
  const alias = "import { makeImportViolations as renamed } from '../helpers/js-import-guard-2105.mjs'"
  assert.ok(!/^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(alias), '別名匯入不算真匯入 makeImportViolations')
  assert.ok(!boundNames(lexJs(alias).tokens).has('makeImportViolations'), '別名匯入不綁定 makeImportViolations 本名')
})
