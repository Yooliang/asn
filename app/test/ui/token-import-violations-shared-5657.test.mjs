import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const NOT_MIGRATED = ['token-font-about-panel-2105', 'token-font-ask-box-2105', 'token-font-choice-card-2105', 'token-font-kit-2105', 'token-radius-choice-card-2105', 'token-radius-group-2105', 'token-radius-shared-look-2105', 'token-spacing-open-wait-2105', 'token-spacing-skin-common-2105']
const OWN_SHARED_OK = ['token-radius-about-panel-2105 decodeRefs', 'token-radius-about-panel-2105 referencesSheet', 'token-radius-about-panel-2105 redefinesToken', 'token-radius-skin-common-2105 radiusVarRefs', 'token-radius-skin-common-2105 decodeRefs', 'token-radius-skin-common-2105 referencesSheet', 'token-radius-skin-common-2105 redefinesToken', 'token-spacing-group-2105 spJsHit', 'token-spacing-mobile-css-2105 spJsHit', 'token-spacing-modern-2105 spJsHit', 'token-spacing-open-wait-2105 decodeEntities', 'token-spacing-style-settings-2105 spJsHit', 'token-spacing-style-shell-2105 spJsHit', 'token-spacing-voice-screen-2105 decodeRefs', 'token-spacing-voice-screen-2105 spJsHit', 'token-spacing-voice-screen-2105 stripCodeComments']
const readGuards = () => fs.readdirSync(here).filter(file => file.endsWith('.test.mjs') && file !== path.basename(fileURLToPath(import.meta.url))).map(file => [file.slice(0, -'.test.mjs'.length), fs.readFileSync(path.join(here, file), 'utf8')])
const factoryGuards = guards => guards.filter(([, source]) => source.includes('makeImportViolations') && (lexJs(source).tokens.some(token => token.kind === 'name' && token.value === 'makeImportViolations') || splitLines(source).some(line => line.startsWith('const BANNED_NAMES =') && line.includes("'makeImportViolations'"))))
const unlistedGuards = guards => { const factory = new Set(factoryGuards(guards).map(([guard]) => guard)); return guards.map(([guard]) => guard).filter(guard => /^token-.*-2105$/.test(guard) && !factory.has(guard) && !NOT_MIGRATED.includes(guard)) }
const sharedExits = new Set(fs.readdirSync(path.join(here, '../helpers')).filter(file => file.endsWith('-2105.mjs')).flatMap(file => [...fs.readFileSync(path.join(here, '../helpers', file), 'utf8').matchAll(/^export (?:const|let|function|class) ([\w$]+)/gm)].map(m => m[1])))
const ownDefsLines = source => { const lines = splitLines(source); return splitLines(lexJs(source).masked).flatMap((line, at) => line.startsWith('const OWN_DEFS =') ? [lines[at]] : []) }
const ownDefsViolations = (guard, source) => {
  const uses = lexJs(source).tokens.filter(token => token.kind === 'name' && token.value === 'OWN_DEFS').length, found = ownDefsLines(source)
  if (!found.length) return uses ? ['OWN_DEFS 要是行首的一行宣告'] : []
  if (found.length !== 1 || uses !== 2) return ['OWN_DEFS 只准宣告一次、只交給工廠用一次']
  const entries = [...found[0].matchAll(/([\w$]+): (?:'([^'\\]*)'|"([^"\\]*)")/g)].map(m => [m[1], m[2] ?? m[3]])
  if (found[0] !== 'const OWN_DEFS = { ' + entries.map(([name, own]) => name + ': ' + (own.includes("'") ? '"' + own + '"' : "'" + own + "'")).join(', ') + ' }') return ['OWN_DEFS 要是一行純字串物件']
  return entries.flatMap(([name, own]) => [
    ...(boundNames(lexJs(own).tokens).has(name) ? [] : [name + ' 的前綴沒有宣告 ' + name]),
    ...(splitLines(source).filter(line => line.startsWith(own)).length === 1 ? [] : [name + ' 的前綴在檔裡要恰有一行']),
    ...(sharedExits.has(name) && !OWN_SHARED_OK.includes(guard + ' ' + name) ? [name + ' 是共用出口，不准豁免成本地定義'] : []),
  ])
}

test('#5657 makeImportViolations 共用出口：與已遷守門原本地定義等價以上的嚴格判定（ownDefs 二次綁定／重新指派／內層遮蔽不弱化）', () => {
  const exact = "import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"
  const check = makeImportViolations([exact], ['boundNames', 'makeImportViolations', 'ownThing'], { ownThing: 'const ownThing = () =>' })
  assert.deepEqual(check(exact + '\nconst ownThing = () => 1\n'), [])
  assert.deepEqual(check(exact + '\r\nconst ownThing = () => 1\r\n'), [])
  assert.deepEqual(check('const ownThing = () => 1\n'), ['missing exact import: ' + exact])
  assert.deepEqual(check(exact + '\nconst boundNames = () => {}\n'), ['local redefinition: boundNames'])
  assert.deepEqual(check(exact + '\nconst ownThing = () => 1\nconst f = ownThing => ownThing\n'), ['local redefinition: ownThing'])
  assert.deepEqual(check(exact + '\nconst ownThing = () => 1\nownThing = evil\n'), ['local redefinition: ownThing'])
  assert.deepEqual(check(exact + '\nconst ownThing = () => 1\nconst g = () => { const ownThing = evil }\n'), ['local redefinition: ownThing'])
  assert.deepEqual(check(exact + '\nconst ownThing = () => 1\n++ownThing\n'), ['local redefinition: ownThing'])
  assert.deepEqual(check(exact + '\nconst ownThing = () => 1\nconst s = `\nconst ownThing = () => x\n`\n'), ['local redefinition: ownThing'])
  assert.deepEqual(check('// ' + exact + '\n'), ['missing exact import: ' + exact])
  const plain = makeImportViolations([exact], ['boundNames', 'makeImportViolations'])
  assert.deepEqual(plain(exact + '\nconst x = 1\n'), [])
  assert.deepEqual(plain(exact + '\r\nconst makeImportViolations = () => {}\r\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(plain(exact + '\nconst f = makeImportViolations => makeImportViolations\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(plain(exact + '\nconst f = () => { const makeImportViolations = evil }\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(check(exact + '\nconst f = makeImportViolations => makeImportViolations\n'), ['local redefinition: makeImportViolations'])
  assert.deepEqual(check(exact + '\nconst f = () => { const makeImportViolations = evil }\n'), ['local redefinition: makeImportViolations'])
  const own = makeImportViolations([exact], ['sheetLoaded'], { sheetLoaded: 'const sheetLoaded = (pg, html, want) =>' })
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\n'), [])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\nconst sheetLoaded = evil\n'), ['local redefinition: sheetLoaded'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = evil\n'), ['local redefinition: sheetLoaded'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\nsheetLoaded = evil\n'), ['local redefinition: sheetLoaded'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\nconst f = sheetLoaded => sheetLoaded\n'), ['local redefinition: sheetLoaded'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\nconst f = () => { const sheetLoaded = evil }\n'), ['local redefinition: sheetLoaded'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => { const sheetLoaded = evil }\n'), ['local redefinition: sheetLoaded'])
  const readOwn = makeImportViolations([exact], ['read'], { read: "const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel =>" })
  const rootLine = "const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => rel\n"
  assert.deepEqual(readOwn(exact + '\n' + rootLine), [])
  assert.deepEqual(readOwn(exact + '\n' + rootLine + 'read = evil\n'), ['local redefinition: read'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\n++sheetLoaded\n'), ['local redefinition: sheetLoaded'])
  assert.deepEqual(own(exact + '\nconst sheetLoaded = (pg, html, want) => true\nconst s = `\nconst sheetLoaded = (pg, html, want) => x\n`\n'), ['local redefinition: sheetLoaded'])
  const voiceOwn = makeImportViolations([exact], ['referencesVoiceScreen'], { referencesVoiceScreen: 'const referencesVoiceScreen = (page, html) =>' })
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\n'), [])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\nconst referencesVoiceScreen = evil\n'), ['local redefinition: referencesVoiceScreen'])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = evil\n'), ['local redefinition: referencesVoiceScreen'])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\nreferencesVoiceScreen = evil\n'), ['local redefinition: referencesVoiceScreen'])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\nconst f = referencesVoiceScreen => referencesVoiceScreen\n'), ['local redefinition: referencesVoiceScreen'])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\nconst f = () => { const referencesVoiceScreen = evil }\n'), ['local redefinition: referencesVoiceScreen'])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\n++referencesVoiceScreen\n'), ['local redefinition: referencesVoiceScreen'])
  assert.deepEqual(voiceOwn(exact + '\nconst referencesVoiceScreen = (page, html) => true\nconst s = `\nconst referencesVoiceScreen = (page, html) => x\n`\n'), ['local redefinition: referencesVoiceScreen'])
  const styleOwn = makeImportViolations([exact], ['referencesStyleSettings'], { referencesStyleSettings: 'const referencesStyleSettings = (page, html) =>' })
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\n'), [])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst referencesStyleSettings = evil\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = evil\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\nreferencesStyleSettings = evil\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst f = referencesStyleSettings => referencesStyleSettings\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst f = () => { const referencesStyleSettings = evil }\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\n++referencesStyleSettings\n'), ['local redefinition: referencesStyleSettings'])
  assert.deepEqual(styleOwn(exact + '\nconst referencesStyleSettings = (page, html) => true\nconst s = `\nconst referencesStyleSettings = (page, html) => x\n`\n'), ['local redefinition: referencesStyleSettings'])
})

test('#5657 已遷守門走共用 makeImportViolations、本地定義不再存在（#6837 自己掃，不列檔名）', () => {
  const guards = factoryGuards(readGuards())
  assert.ok(guards.length >= 60, `只掃到 ${guards.length} 支走共用工廠的守門，至少要六十支`)
  assert.deepEqual(unlistedGuards(readGuards()), [], '沒走共用工廠、也不在 NOT_MIGRATED 裡：改回本地定義，或新守門沒接共用工廠')
  for (const [guard, source] of guards) {
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, guard + ' 要有一行真匯入從 js-import-guard helper 匯入 makeImportViolations')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeImportViolations'), guard + ' 匯入清單要有裸名 makeImportViolations、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeImportViolations'"), guard + ' 的 BANNED_NAMES 那行要釘住 makeImportViolations')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeImportViolations'), guard + ' 不得在匯入行之外綁定 makeImportViolations')
    const factoryLine = ownDefsLines(source).length > 0
      ? 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS)'
      : 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES)'
    assert.equal(lines.filter(line => line === factoryLine).length, 1, guard + ' 工廠定義恰為逐字釘住的那一行、不准多帶參數偷豁免')
    assert.deepEqual(ownDefsViolations(guard, source), [], guard + ' 的 OWN_DEFS 豁免')
    const restWithoutFactory = lines.filter(line => line !== importLine && line !== factoryLine).join('\n')
    assert.ok(!boundNames(lexJs(restWithoutFactory).tokens).has('importViolations'), guard + ' 不得在工廠行之外綁定 importViolations（含內層遮蔽）')
    assert.ok(!lines.some(line => line.startsWith('const importViolations =') && line !== factoryLine), guard + ' 不得有本地 importViolations 本體或改過參數的工廠行')
  }
  const alias = "import { makeImportViolations as renamed } from '../helpers/js-import-guard-2105.mjs'"
  assert.ok(!/^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(alias), '別名匯入不算真匯入 makeImportViolations')
  assert.ok(!boundNames(lexJs(alias).tokens).has('makeImportViolations'), '別名匯入不綁定 makeImportViolations 本名')
})
test('#6837 自己掃：新守門不用登記就查得到，改回本地定義、連匯入行一起拿掉都不會漏', () => {
  const line = "import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"
  const banned = "const BANNED_NAMES = ['importViolations', 'makeImportViolations']"
  const local = 'const importViolations = source => []'
  const found = source => factoryGuards([['token-new-guard-2105', source]]).length
  assert.equal(found(line + '\n' + banned + '\n'), 1)
  assert.equal(found("import { makeImportViolations as renamed } from '../helpers/js-import-guard-2105.mjs'\n"), 1)
  assert.equal(found("import {\n  makeImportViolations,\n} from '../helpers/js-import-guard-2105.mjs'\n"), 1)
  assert.equal(found(banned + '\n' + local + '\n'), 1)
  assert.equal(found("const sample = \"import { makeImportViolations } from 'x'\"\n"), 0)
  assert.deepEqual(unlistedGuards([['token-new-guard-2105', local + '\n']]), ['token-new-guard-2105'])
  assert.deepEqual(unlistedGuards([['token-new-guard-2105', line + '\n' + banned + '\n']]), [])
  const real = readGuards()
  const [guard, source] = factoryGuards(real).find(([name]) => !NOT_MIGRATED.includes(name))
  const gone = source.replaceAll('makeImportViolations', 'x')
  assert.deepEqual(unlistedGuards(real.map(entry => entry[0] === guard ? [guard, gone] : entry)), [guard])
})
test('#6837 OWN_DEFS 自己認：豁免要真的對到一行本地定義，不准拿來放過共用出口', () => {
  const factory = 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS)\n'
  const guard = 'token-new-guard-2105'
  const ok = "const OWN_DEFS = { ownThing: 'const ownThing = () =>' }\n" + factory + 'const ownThing = () => 1\n'
  assert.deepEqual(ownDefsViolations(guard, ok), [])
  assert.deepEqual(ownDefsViolations(guard, 'const x = 1\n'), [])
  assert.deepEqual(ownDefsViolations(guard, ok + 'OWN_DEFS.scan = evil\n'), ['OWN_DEFS 只准宣告一次、只交給工廠用一次'])
  assert.deepEqual(ownDefsViolations(guard, factory), ['OWN_DEFS 要是行首的一行宣告'])
  assert.deepEqual(ownDefsViolations(guard, "const OWN_DEFS = { ownThing: 'const ownThing = () =>', ...more }\n" + factory), ['OWN_DEFS 要是一行純字串物件'])
  assert.deepEqual(ownDefsViolations(guard, "const OWN_DEFS = { ownThing: 'const other = ' }\n" + factory + 'const other = 1\n'), ['ownThing 的前綴沒有宣告 ownThing'])
  assert.deepEqual(ownDefsViolations(guard, "const OWN_DEFS = { ownThing: 'const ownThing = () =>' }\n" + factory), ['ownThing 的前綴在檔裡要恰有一行'])
  assert.deepEqual(ownDefsViolations(guard, "const OWN_DEFS = { lexJs: 'const lexJs = () =>' }\n" + factory + 'const lexJs = () => 1\n'), ['lexJs 是共用出口，不准豁免成本地定義'])
  const shared = "const OWN_DEFS = { spJsHit: 'const spJsHit = text =>' }\n" + factory + 'const spJsHit = text => false\n'
  assert.deepEqual(ownDefsViolations(guard, shared), ['spJsHit 是共用出口，不准豁免成本地定義'])
  assert.deepEqual(ownDefsViolations('token-spacing-group-2105', shared), [])
})
