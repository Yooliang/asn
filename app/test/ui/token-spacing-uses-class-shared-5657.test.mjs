import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { usesClass } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { bannedNamesOf, boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 usesClass 共用出口：整詞邊界判定、location.search 不算用到 search', () => {
  assert.equal(usesClass('class="sp-card"', 'sp-card'), true)
  assert.equal(usesClass('.sp-card{', 'sp-card'), true)
  assert.equal(usesClass('sp-card', 'sp-card'), true)
  assert.equal(usesClass('SP-CARD', 'sp-card'), true)
  assert.equal(usesClass('xsp-card', 'sp-card'), false)
  assert.equal(usesClass('sp-cardx', 'sp-card'), false)
  assert.equal(usesClass('sp-card-2', 'sp-card'), false)
  assert.equal(usesClass('_sp-card', 'sp-card'), false)
  assert.equal(usesClass('9sp-card', 'sp-card'), false)
  assert.equal(usesClass('ésp-card', 'sp-card'), false)
  assert.equal(usesClass('sp-cardé', 'sp-card'), false)
  assert.equal(usesClass('', 'sp-card'), false)
  assert.equal(usesClass('a.b', 'a.b'), true)
  assert.equal(usesClass('axb', 'a.b'), false)
  assert.equal(usesClass('location.search', 'search'), false)
  assert.equal(usesClass('x search y', 'search'), true)
  assert.equal(usesClass('location.search', 'location'), true)
})

test('#5657 已用二十三支 spacing 守門走共用 usesClass、本地定義不再存在', () => {
  const names = ['token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-choice-card-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-mobile-page-2105', 'token-spacing-modern-2105', 'token-spacing-open-wait-2105', 'token-spacing-parts-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
  assert.equal(names.length, 23)
  assert.equal(new Set(names).size, names.length)
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => { const source = fs.readFileSync(path.join(here, file), 'utf8'); const maskedLines = splitLines(lexJs(source).masked); return splitLines(source).some((line, index) => /^import \{[^}]*\busesClass\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line) && /^import \{[^}]*\busesClass\b[^}]*\} from /.test(maskedLines[index] ?? '')) }).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 usesClass 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const maskedLines = splitLines(lexJs(source).masked)
    const importIndex = lines.findIndex((line, index) => /^import \{[^}]*\busesClass\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line) && /^import \{[^}]*\busesClass\b[^}]*\} from /.test(maskedLines[index] ?? ''))
    assert.ok(importIndex >= 0, name + ' 要有一行真匯入從 spacing scan helper 匯入 usesClass、不是註解或字串裡的同形行')
    assert.ok(lines[importIndex].match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('usesClass'), name + ' 匯入清單要有裸名 usesClass、不准別名頂替')
    const bannedIndex = lines.findIndex((line, index) => line.startsWith('const BANNED_NAMES =') && (maskedLines[index] ?? '').startsWith('const BANNED_NAMES ='))
    assert.ok(bannedIndex >= 0, name + ' BANNED_NAMES 要是真宣告、不是註解或字串裡的同形行')
    assert.ok((bannedNamesOf(source) ?? []).includes('usesClass'), name + ' 的 BANNED_NAMES 那行要釘住 usesClass')
    const rest = lines.filter((line, index) => index !== importIndex).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('usesClass'), name + ' 不得在匯入行之外綁定 usesClass')
    const used = lines.filter((line, index) => index !== importIndex && index !== bannedIndex).join('\n')
    assert.ok(/(?<![\w$.])usesClass\b/.test(lexJs(used).masked), name + ' 要實際引用裸名 usesClass、不是只匯入不用或掛在物件後面')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
