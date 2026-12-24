import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 makeImportViolations 共用出口：與六十支已遷守門原本地定義等價以上的嚴格判定（ownDefs 二次綁定／重新指派／內層遮蔽不弱化）', () => {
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

test('#5657 已遷六十支守門走共用 makeImportViolations、本地定義不再存在', () => {
  for (const guard of ['token-spacing-about-panel-2105', 'token-spacing-ask-box-2105', 'token-spacing-launch-stage-2105', 'token-inline-shot-2105', 'token-font-account-card-2105', 'token-font-chat-media-2105', 'token-font-group-2105', 'token-font-launch-stage-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-update-panel-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-aero-2105', 'token-font-style-base-2105', 'token-font-style-settings-2105', 'token-font-style-shell-2105', 'token-spacing-aero-2105', 'token-spacing-choice-card-2105', 'token-spacing-mobile-page-2105', 'token-spacing-shared-look-2105', 'token-spacing-voice-screen-2105', 'token-radius-about-panel-2105', 'token-radius-chat-media-2105', 'token-radius-style-base-2105', 'token-radius-launch-stage-2105', 'token-radius-line-2105', 'token-radius-mobile-page-2105', 'token-radius-parts-2105', 'token-radius-style-shell-2105', 'token-spacing-style-settings-2105', 'token-spacing-account-card-2105', 'token-spacing-parts-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-update-panel-2105', 'token-spacing-kit-2105', 'token-font-voice-screen-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-style-base-2105', 'token-spacing-style-shell-2105', 'token-radius-style-settings-2105', 'token-radius-account-card-2105', 'token-radius-update-panel-2105', 'token-spacing-chat-media-2105', 'token-spacing-group-2105', 'token-spacing-line-2105', 'token-radius-aero-2105', 'token-radius-mobile-css-2105', 'token-radius-site-official-sub-2105', 'token-font-modern-2105', 'token-radius-ask-box-2105', 'token-radius-skin-common-2105', 'token-radius-kit-2105', 'token-radius-modern-2105', 'token-radius-relogin-drawer-2105', 'token-radius-voice-screen-2105']) {
    const source = fs.readFileSync(path.join(here, guard + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, guard + ' 要有一行真匯入從 js-import-guard helper 匯入 makeImportViolations')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeImportViolations'), guard + ' 匯入清單要有裸名 makeImportViolations、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeImportViolations'"), guard + ' 的 BANNED_NAMES 那行要釘住 makeImportViolations')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeImportViolations'), guard + ' 不得在匯入行之外綁定 makeImportViolations')
    const factoryLine = ['token-spacing-voice-screen-2105', 'token-spacing-style-settings-2105', 'token-radius-about-panel-2105', 'token-radius-chat-media-2105', 'token-radius-style-base-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-style-base-2105', 'token-spacing-style-shell-2105', 'token-spacing-chat-media-2105', 'token-spacing-group-2105', 'token-spacing-line-2105', 'token-radius-account-card-2105', 'token-radius-update-panel-2105', 'token-radius-skin-common-2105'].includes(guard)
      ? 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES, OWN_DEFS)'
      : 'const importViolations = makeImportViolations(EXACT_IMPORTS, BANNED_NAMES)'
    assert.equal(lines.filter(line => line === factoryLine).length, 1, guard + ' 工廠定義恰為逐字釘住的那一行、不准多帶參數偷豁免')
    const restWithoutFactory = lines.filter(line => line !== importLine && line !== factoryLine).join('\n')
    assert.ok(!boundNames(lexJs(restWithoutFactory).tokens).has('importViolations'), guard + ' 不得在工廠行之外綁定 importViolations（含內層遮蔽）')
    assert.ok(!lines.some(line => line.startsWith('const importViolations =') && line !== factoryLine), guard + ' 不得有本地 importViolations 本體或改過參數的工廠行')
  }
  const alias = "import { makeImportViolations as renamed } from '../helpers/js-import-guard-2105.mjs'"
  assert.ok(!/^import \{[^}]*\bmakeImportViolations(?!\s+as\b)[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(alias), '別名匯入不算真匯入 makeImportViolations')
  assert.ok(!boundNames(lexJs(alias).tokens).has('makeImportViolations'), '別名匯入不綁定 makeImportViolations 本名')
})
