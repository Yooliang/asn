import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeReferencesSheet } from '../helpers/sheet-live-2105.mjs'
import { boundNames, lexJs, stripHtmlComments } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'
import { decodePct } from '../helpers/const-fold-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const PINNED = {
  'token-spacing-about-panel-2105': ["referencesAboutPanel", "const referencesAboutPanel = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'about-panel.css', 'parts/about-panel.css')"],
  'token-spacing-aero-2105': ["referencesAero", "const referencesAero = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'aero.css', 'themes/aero/aero.css', [h => h.replace(/\\/\\*[\\s\\S]*?\\*\\//g, ' ')])"],
  'token-spacing-ask-box-2105': ["referencesAskBox", "const referencesAskBox = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'ask-box.css', 'parts/ask-box.css')"],
  'token-spacing-shared-look-2105': ["referencesSharedLook", "const referencesSharedLook = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'shared-look.css', 'themes/base/shared-look.css', [h => h.replace(/\\/\\*[\\s\\S]*?\\*\\//g, ' ')])"],
  'token-spacing-voice-screen-2105': ["referencesVoiceScreen", "const referencesVoiceScreen = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'voice-screen.css', 'parts/voice-screen.css')"],
}
const CSS_COMMENT_VARIANT = ", [h => h.replace(/\\/\\*[\\s\\S]*?\\*\\//g, ' ')]"
const creationOf = source => {
  const found = splitLines(source).flatMap(line => {
    const m = /^const (references[A-Z]\w*) = makeReferencesSheet\(decodeRefs, stripHtmlComments, decodePct, '([\w-]+\.css)', '((?:[\w-]+\/)+\2)'(.*)\)$/.exec(line)
    return m && ['', CSS_COMMENT_VARIANT].includes(m[4]) && source.includes("read('ui/" + m[3] + "')") ? [[m[1], line]] : []
  })
  return found.length === 1 ? found[0] : undefined
}
const decodeRefs = text => text.replaceAll('%2d', '-')
const referencesVoiceScreen = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'voice-screen.css', 'parts/voice-screen.css')
const referencesAero = makeReferencesSheet(decodeRefs, stripHtmlComments, decodePct, 'aero.css', 'themes/aero/aero.css', [h => h.replace(/\/\*[\s\S]*?\*\//g, ' ')])

test('#5657 makeReferencesSheet 共用工廠：真引用、傳入的 decodeRefs 解碼後引用、註解拆字都算', () => {
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<link rel="stylesheet" href="../../parts/voice-screen.css">'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<link rel="stylesheet" href="../../parts/voice%2dscreen.css">'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<style>@import "../../parts/VOICE-SCREEN.CSS";</style>'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', 'voice-<!--x-->screen.css'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../parts/voice-screen.css">'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<p>voice%2dscreen.css</p>'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../parts/voice-screen%2ecss">'), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', "<p>'voice-screen' + '.css'</p>"), true)
})

test('#5657 makeReferencesSheet 共用工廠：別的樣式表與 sheet 名的點被跳脫、不誤判', () => {
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<link rel="stylesheet" href="../../parts/voice.css">'), false)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<p>voice-screenXcss</p>'), false)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<p>voice-screen</p>'), false)
  assert.equal(referencesVoiceScreen('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../parts/other%2ecss">'), false)
})

test('#5657 makeReferencesSheet extraVariants：CSS 註解抹除變體才抓得到的引用算、沒傳不算', () => {
  assert.equal(referencesAero('pages/chat/chat.html', "aero/*x*/.css"), true)
  assert.equal(referencesVoiceScreen('pages/list/list.html', "voice-screen/*x*/.css"), false)
  assert.equal(referencesAero('pages/chat/chat.html', '<link rel="stylesheet" href="../../themes/modern/modern.css">'), false)
})

test('#5657 已遷 spacing 守門走共用工廠建立 references 判定、本地定義不再存在', () => {
  const migrated = [...new Set([...guardsImporting('makeReferencesSheet', 'sheet-live-2105'), ...[...tokenGuards()].filter(([guard, source]) => guard.startsWith('token-spacing-') && source.includes('makeReferencesSheet')).map(([guard]) => guard)])].sort()
  assert.ok(migrated.length >= 5, `已遷守門至少 5 支，只掃到 ${migrated.length} 支`)
  assert.deepEqual(strayLocals('makeReferencesSheet'), [], '守門不得自己寫一份 makeReferencesSheet，要走共用')
  assert.deepEqual(Object.keys(PINNED).filter(name => !migrated.includes(name)), [], '釘住建立行的守門都要掃得到')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeReferencesSheet\b[^}]*\} from '\.\.\/helpers\/sheet-live-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 sheet-live-2105 匯入 makeReferencesSheet')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeReferencesSheet'), name + ' 匯入清單要有裸名 makeReferencesSheet、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeReferencesSheet'), name + ' 的 BANNED_NAMES 那行要釘住 makeReferencesSheet')
    const expected = creationOf(source)
    assert.ok(expected, name + ' 要恰有一行 references 由共用工廠建立，樣式表要是這支守門自己讀的那一張')
    if (PINNED[name]) assert.deepEqual(expected, PINNED[name], name + ' 的建立行要逐字釘住')
    const creations = lines.filter(line => line === expected[1])
    assert.equal(creations.length, 1, name + ' 的 ' + expected[0] + ' 只能由共用工廠建立一次、傳入自家 decodeRefs／stripHtmlComments／decodePct 與 sheet 名／路徑')
    const rest = lines.filter(line => line !== importLine && line !== creations[0]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeReferencesSheet'), name + ' 不得在匯入行與建立行之外綁定 makeReferencesSheet')
    assert.ok(!boundNames(lexJs(rest).tokens).has(expected[0]), name + ' 不得在建立行之外綁定 ' + expected[0])
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
