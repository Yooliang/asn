import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeReferencesReloginDrawer } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const decodeRefs = text => text.replaceAll('%2e', '.')
const stripLineComments = text => text.replace(/\/\/[^\n]*/g, '')
const referencesReloginDrawer = makeReferencesReloginDrawer(decodeRefs, stripLineComments)

test('#5657 referencesReloginDrawer 共用工廠：真引用、傳入的 decodeRefs 解碼後引用都算', () => {
  assert.equal(referencesReloginDrawer('pages/a.html', '<link rel="stylesheet" href="../parts/relogin-drawer.css">'), true)
  assert.equal(referencesReloginDrawer('pages/a.html', 'relogin-drawer%2ecss'), true)
  assert.equal(referencesReloginDrawer('pages/a.html', '<style>@import "../parts/RELOGIN-DRAWER.CSS";</style>'), true)
})

test('#5657 referencesReloginDrawer 共用工廠：註釋裡的引用與別的樣式表不算', () => {
  assert.equal(referencesReloginDrawer('pages/a.html', '/* ../parts/relogin-drawer.css */'), false)
  assert.equal(referencesReloginDrawer('pages/a.html', '// ../parts/relogin-drawer.css'), false)
  assert.equal(referencesReloginDrawer('pages/a.html', '<link rel="stylesheet" href="../parts/relogin.css">'), false)
  assert.equal(referencesReloginDrawer('pages/a.html', '<p>relogin-drawer</p>'), false)
})

test('#5657 已遷三支 radius 守門走共用工廠建立 referencesReloginDrawer、本地定義不再存在', () => {
  const migrated = ['token-radius-kit-2105', 'token-radius-relogin-drawer-2105', 'token-radius-style-shell-2105']
  assert.equal(migrated.length, 3)
  assert.equal(new Set(migrated).size, migrated.length)
  const users = fs.readdirSync(here).filter(name => /^token-radius-.*-2105\.test\.mjs$/.test(name) && fs.readFileSync(path.join(here, name), 'utf8').includes('makeReferencesReloginDrawer')).map(name => name.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(users, [...migrated].sort(), '用共用工廠的 radius 守門恰為登記三支，新增遷移要同步登記')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeReferencesReloginDrawer\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 makeReferencesReloginDrawer')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeReferencesReloginDrawer'), name + ' 匯入清單要有裸名 makeReferencesReloginDrawer、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeReferencesReloginDrawer'), name + ' 的 BANNED_NAMES 那行要釘住 makeReferencesReloginDrawer')
    const creations = lines.filter(line => line === 'const referencesReloginDrawer = makeReferencesReloginDrawer(decodeRefs, stripLineComments)')
    assert.equal(creations.length, 1, name + ' 的 referencesReloginDrawer 只能由共用工廠建立一次、傳入自家 decodeRefs 與 stripLineComments')
    const rest = lines.filter(line => line !== importLine && line !== creations[0]).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeReferencesReloginDrawer'), name + ' 不得在匯入行與建立行之外綁定 makeReferencesReloginDrawer')
    assert.ok(!boundNames(lexJs(rest).tokens).has('referencesReloginDrawer'), name + ' 不得在建立行之外綁定 referencesReloginDrawer')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
