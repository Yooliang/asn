import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeVariantSheetMention, makeVariantSheetRef } from '../helpers/sheet-live-2105.mjs'
import { boundNames, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'
import { decodeRefs, stripCssComments } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { decodePct } from '../helpers/const-fold-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const unescapeNames = source => source.replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const compactNames = source => unescapeNames(source).replace(/['"`+\s]/g, '')
const referencesStyleSettings = makeVariantSheetRef(decodeRefs, stripHtmlComments, stripCssComments, stripJsComments, decodePct, 'style-settings.css', 'parts/style-settings.css')
const mentionsStyleSettings = makeVariantSheetMention(decodeRefs, stripHtmlComments, stripCssComments, stripJsComments, 'style-settings.css')

test('#5657 makeVariantSheetRef 共用工廠：真引用、註解拆字、entity 與 percent 換行變體都算', () => {
  assert.equal(referencesStyleSettings('pages/list/list.html', '<link rel="stylesheet" href="../../parts/style-settings.css">'), true)
  assert.equal(referencesStyleSettings('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../parts/style-settings%2ecss">'), true)
  assert.equal(referencesStyleSettings('pages/list/list.html', 'style-<!--x-->settings.css'), true)
  assert.equal(referencesStyleSettings('pages/list/list.html', 'style-//x&#10;settings.css'), true)
  assert.equal(referencesStyleSettings('pages/list/list.html', 'style-//x%0Asettings.css'), true)
  assert.equal(referencesStyleSettings('pages/list/list.html', '<p>style-settingsXcss</p>'), false)
  assert.equal(referencesStyleSettings('pages/list/list.html', '<link rel="stylesheet" href="../../parts/style.css">'), false)
})

test('#5657 makeVariantSheetMention 共用工廠：提及、JS 註解拆字、entity 與 percent 換行變體都算', () => {
  assert.equal(mentionsStyleSettings('/* style-settings.css */'), true)
  assert.equal(mentionsStyleSettings('style-//x\nsettings.css'), true)
  assert.equal(mentionsStyleSettings('style-//x&#10;settings.css'), true)
  assert.equal(mentionsStyleSettings('style-//x%0Asettings.css'), true)
  assert.equal(mentionsStyleSettings('style-settingsXcss'), false)
  assert.equal(mentionsStyleSettings('style.css'), false)
})

test('#5657 已遷一支 spacing 守門走共用工廠建立 references／mentions 判定、本地定義不再存在', () => {
  const migrated = ['token-spacing-style-settings-2105']
  assert.equal(migrated.length, 1)
  const users = fs.readdirSync(here).filter(name => /^token-spacing-.*-2105\.test\.mjs$/.test(name) && (compactNames(fs.readFileSync(path.join(here, name), 'utf8')).includes('makeVariantSheetRef') || compactNames(fs.readFileSync(path.join(here, name), 'utf8')).includes('makeVariantSheetMention'))).map(name => name.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(users, [...migrated].sort(), '用共用工廠的 spacing 守門恰為登記一支，新增遷移要同步登記')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const maskedLines = splitLines(lexJs(source).masked)
    const importAt = maskedLines.findIndex(line => /^import \{[^}]*\bmakeVariantSheetRef\b[^}]*\} from /.test(line))
    const importLine = importAt >= 0 && /^import \{[^}]*\bmakeVariantSheetRef\b[^}]*\} from '\.\.\/helpers\/sheet-live-2105\.mjs'$/.test(lines[importAt]) ? lines[importAt] : undefined
    assert.ok(importLine, name + ' 要有一行真匯入從 sheet-live-2105 匯入 makeVariantSheetRef')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeVariantSheetRef'), name + ' 匯入清單要有裸名 makeVariantSheetRef、不准別名頂替')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeVariantSheetMention'), name + ' 匯入清單要有裸名 makeVariantSheetMention、不准別名頂替')
    const bannedAt = maskedLines.findIndex(line => line.startsWith('const BANNED_NAMES ='))
    const bannedLine = bannedAt >= 0 ? lines[bannedAt] : undefined
    const bannedInner = bannedLine && /^const BANNED_NAMES = \[((?:'[^']*'(?:, '[^']*')*)?)\]$/.exec(bannedLine)?.[1]
    assert.ok(bannedInner && bannedInner.includes("'makeVariantSheetRef'") && bannedInner.includes("'makeVariantSheetMention'"), name + ' 的 BANNED_NAMES 括號內要釘住兩個工廠名（行尾註解不算）')
    const creations = [
      "const referencesStyleSettings = makeVariantSheetRef(decodeRefs, stripHtmlComments, stripCssComments, stripJsComments, decodePct, 'style-settings.css', 'parts/style-settings.css')",
      "const mentionsStyleSettings = makeVariantSheetMention(decodeRefs, stripHtmlComments, stripCssComments, stripJsComments, 'style-settings.css')",
    ]
    for (const creation of creations) {
      assert.equal(lines.filter(line => line === creation).length, 1, name + ' 只能由共用工廠建立一次、字串參數逐字釘住：' + creation)
      assert.equal(maskedLines.filter(line => line === lexJs(creation).masked).length, 1, name + ' 建立行不得藏在註解／字串裡：' + creation)
    }
    const rest = lines.filter(line => line !== importLine && !creations.includes(line)).join('\n')
    for (const bound of ['makeVariantSheetRef', 'makeVariantSheetMention', 'referencesStyleSettings', 'mentionsStyleSettings']) {
      assert.ok(!boundNames(lexJs(rest).tokens).has(bound), name + ' 不得在匯入行與建立行之外綁定 ' + bound)
      assert.ok(!new RegExp('globalThis(?:\\.' + bound + '|\\[' + bound + '\\])=').test(compactNames(rest)), name + ' 不得用 globalThis 指派冒充 ' + bound)
    }
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
