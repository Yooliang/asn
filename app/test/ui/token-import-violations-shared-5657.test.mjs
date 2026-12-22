import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 makeImportViolations 共用出口：與四支 font 及 font voice-screen／spacing 四支原本地定義等價以上的嚴格判定', () => {
  const exact = "import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"
  const check = makeImportViolations([exact], ['boundNames', 'makeImportViolations'])
  assert.deepEqual(check(exact + '\nconst x = 1\n'), [])
  assert.deepEqual(check('const x = 1\n'), ['missing exact import: ' + exact])
  assert.deepEqual(check(exact + '\nconst boundNames = () => {}\n'), ['local redefinition: boundNames'])
  assert.deepEqual(check(exact + '\r\nconst makeImportViolations = () => {}\r\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(check('// ' + exact + '\n'), ['missing exact import: ' + exact])
  assert.deepEqual(check(exact + '\nconst f = makeImportViolations => makeImportViolations\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(check(exact + '\nconst f = () => { const makeImportViolations = evil }\n'), ['local redefinition: makeImportViolations'])
  const own = makeImportViolations([exact], ['referencesModern'], { referencesModern: 'const referencesModern = (page, html) =>' })
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\n'), [])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\nconst referencesModern = evil\n'), ['local redefinition: referencesModern'])
  assert.deepEqual(own(exact + '\nconst referencesModern = evil\n'), ['local redefinition: referencesModern'])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\nreferencesModern = evil\n'), ['local redefinition: referencesModern'])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\nconst f = referencesModern => referencesModern\n'), ['local redefinition: referencesModern'])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\nconst f = () => { const referencesModern = evil }\n'), ['local redefinition: referencesModern'])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => { const referencesModern = evil }\n'), ['local redefinition: referencesModern'])
  const readOwn = makeImportViolations([exact], ['read'], { read: "const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel =>" })
  const rootLine = "const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => rel\n"
  assert.deepEqual(readOwn(exact + '\n' + rootLine), [])
  assert.deepEqual(readOwn(exact + '\n' + rootLine + 'read = evil\n'), ['local redefinition: read'])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\n++referencesModern\n'), ['local redefinition: referencesModern'])
  assert.deepEqual(own(exact + '\nconst referencesModern = (page, html) => true\nconst s = `\nconst referencesModern = (page, html) => x\n`\n'), ['local redefinition: referencesModern'])
})

test('#5657 已遷四支 font 與 font voice-screen／spacing 四支守門走共用 makeImportViolations、本地定義不再存在', () => {
  const plain = 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES)'
  const withOwn = 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS)'
  for (const [name, factoryLine] of [['token-font-chat-media-2105', plain], ['token-font-mobile-css-2105', plain], ['token-font-mobile-page-2105', plain], ['token-font-update-panel-2105', plain], ['token-font-voice-screen-2105', plain], ['token-spacing-mobile-css-2105', withOwn], ['token-spacing-modern-2105', withOwn], ['token-spacing-style-base-2105', withOwn], ['token-spacing-style-shell-2105', withOwn]]) {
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
    assert.equal(lines.filter(line => line === factoryLine).length, 1, name + ' 要恰有一行工廠定義：' + factoryLine)
    const restWithoutFactory = lines.filter(line => line !== importLine && line !== factoryLine).join('\n')
    assert.ok(!boundNames(lexJs(restWithoutFactory).tokens).has('importViolations'), name + ' 不得在工廠行之外綁定 importViolations')
    assert.ok(!lines.some(line => /^const importViolations = (?!makeImportViolations\(EXACT_IMPORTS, BANNED_NAMES(?:, OWN_DEFS)?\)$)/.test(line)), name + ' 不得有本地 importViolations 本體')
  }
  const alias = "import { makeImportViolations as renamed } from '../helpers/js-import-guard-2105.mjs'"
  assert.ok(!/^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(alias), '別名匯入不算真匯入 makeImportViolations')
  assert.ok(!boundNames(lexJs(alias).tokens).has('makeImportViolations'), '別名匯入不綁定 makeImportViolations 本名')
})
