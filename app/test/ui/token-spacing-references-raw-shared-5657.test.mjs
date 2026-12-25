import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeRawReferencesSheet } from '../helpers/sheet-live-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { decodePct } from '../helpers/const-fold-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const LOCAL_OK = []
const PINNED = {
  'token-spacing-mobile-page-2105': ["const referencesMobilePage = makeRawReferencesSheet(decodeRefs, decodePct, 'mobile-page.css', 'themes/base/mobile-page.css')", 'referencesMobilePage'],
  'token-spacing-account-card-2105': ["const referencesAccountCard = makeRawReferencesSheet(decodeRefs, decodePct, 'account-card.css', 'parts/account-card.css')", 'referencesAccountCard'],
}
const creationOf = name => splitLines(fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')).flatMap(line => { const m = line.match(/^const (references[A-Z][\w$]*) = makeRawReferencesSheet\(decodeRefs, decodePct, '([\w.-]+\.css)', '((?:[\w-][\w.-]*\/)*([\w.-]+\.css))'\)$/); return m && m[4] === m[2] && fs.existsSync(path.join(here, '../../ui', m[3])) ? [[name, line, m[1]]] : [] })
const decodeRefs = text => text.replaceAll('%2d', '-')
const referencesMobilePage = makeRawReferencesSheet(decodeRefs, decodePct, 'mobile-page.css', 'themes/base/mobile-page.css')

test('#5657 makeRawReferencesSheet 共用工廠：真引用、傳入的 decodeRefs 解碼後引用、media／disabled 剝除後 sheetLive 都算', () => {
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/mobile-page.css">'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/mobile%2dpage.css">'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', '<style>@import "../../themes/base/MOBILE-PAGE.CSS";</style>'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../themes/base/mobile-page%2ecss">'), true)
  assert.equal(referencesMobilePage('pages/list/list.html', "<p>'mobile-page' + '.css'</p>"), true)
})

test('#5657 makeRawReferencesSheet 共用工廠：單變體不拆註解、別的樣式表與 sheet 名的點被跳脫、不誤判', () => {
  assert.equal(referencesMobilePage('pages/list/list.html', 'mobile-<!--x-->page.css'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" href="../../themes/base/mobile.css">'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<p>mobile-pageXcss</p>'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<p>mobile-page</p>'), false)
  assert.equal(referencesMobilePage('pages/list/list.html', '<link rel="stylesheet" media="not all" disabled href="../../themes/base/other%2ecss">'), false)
})

test('#5657 已遷 spacing 守門走共用工廠建立 references、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const names = guardsImporting('makeRawReferencesSheet', 'sheet-live-2105')
  assert.ok(names.length >= 2, `只掃到 ${names.length} 支走共用 makeRawReferencesSheet 的守門，至少要兩支`)
  assert.deepEqual(strayLocals('makeRawReferencesSheet', LOCAL_OK), [], '守門不得自己定義 makeRawReferencesSheet')
  assert.deepEqual(Object.keys(PINNED).filter(name => !names.includes(name)), [], '釘住建立行的守門不再走共用 makeRawReferencesSheet')
  const migrated = names.map(name => PINNED[name] ? [name, ...PINNED[name]] : creationOf(name)[0] ?? [name])
  assert.deepEqual(migrated.filter(entry => entry.length === 1).map(([name]) => name), [], '每支要有一行建立行：const references<名> = makeRawReferencesSheet(decodeRefs, decodePct, \'<sheet>.css\', \'<ui 下真的路徑>\')')
  const users = fs.readdirSync(here).filter(name => /^token-.*-2105\.test\.mjs$/.test(name) && fs.readFileSync(path.join(here, name), 'utf8').includes('makeRawReferencesSheet')).map(name => name.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(users, migrated.map(([name]) => name).sort(), '提到 makeRawReferencesSheet 的守門都要真匯入共用工廠')
  for (const [name, creation, fn] of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeRawReferencesSheet\b[^}]*\} from '\.\.\/helpers\/sheet-live-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 sheet-live-2105 匯入 makeRawReferencesSheet')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeRawReferencesSheet'), name + ' 匯入清單要有裸名 makeRawReferencesSheet、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeRawReferencesSheet'), name + ' 的 BANNED_NAMES 那行要釘住 makeRawReferencesSheet')
    const creations = lines.filter(line => line === creation)
    assert.equal(creations.length, 1, name + ' 的 ' + fn + ' 只能由共用工廠建立一次、傳入自家 decodeRefs／decodePct 與 sheet 名／路徑')
    const rest = lines.filter(line => line !== importLine && line !== creations[0]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeRawReferencesSheet'), name + ' 不得在匯入行與建立行之外綁定 makeRawReferencesSheet')
    assert.ok(!boundNames(lexJs(rest).tokens).has(fn), name + ' 不得在建立行之外綁定 ' + fn)
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
