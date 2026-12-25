import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripCssComments } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { bannedNamesOf, boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 stripCssComments 共用出口：註解換成等長空白、字串內的假註解不動', () => {
  assert.equal(stripCssComments('.a{/*x*/color:red}'), '.a{     color:red}')
  assert.equal(stripCssComments('.a{color:red}/*c*/.b{}'), '.a{color:red}     .b{}')
  assert.equal(stripCssComments('.a{content:"/*"}'), '.a{content:"/*"}')
  assert.equal(stripCssComments(".a{content:'/*'}/*y*/"), ".a{content:'/*'}     ")
  assert.equal(stripCssComments('/*unclosed'), '          ')
  assert.equal(stripCssComments('.a{/* multi\nline */x:1}'), '.a{        \n       x:1}')
  assert.equal(stripCssComments('.a{content:"\\"/*"}/*y*/'), '.a{content:"\\"/*"}     ')
  assert.equal(stripCssComments('.a{x:1}'), '.a{x:1}')
})

test('#5657 已用十一支守門走共用 stripCssComments、本地定義不再存在', () => {
  const names = ['token-radius-about-panel-2105', 'token-radius-launch-stage-2105', 'token-radius-modern-2105', 'token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-radius-voice-screen-2105', 'token-spacing-group-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105']
  assert.equal(names.length, 11)
  assert.equal(new Set(names).size, names.length)
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => splitLines(fs.readFileSync(path.join(here, file), 'utf8')).some(line => /^import \{[^}]*\bstripCssComments\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 stripCssComments 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bstripCssComments\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 spacing scan helper 匯入 stripCssComments')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('stripCssComments'), name + ' 匯入清單要有裸名 stripCssComments、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bstripCssComments\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    assert.ok(maskedLines.some(line => line.startsWith('const BANNED_NAMES =')), name + ' BANNED_NAMES 要是真宣告、不是註解或字串裡的同形行')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES =')), banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('stripCssComments'), name + ' 的 BANNED_NAMES 那行要釘住 stripCssComments')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('stripCssComments'), name + ' 不得在匯入行之外綁定 stripCssComments')
    const used = lines.filter(line => line !== importLine && line !== bannedLine).join('\n')
    assert.ok(/\bstripCssComments\b/.test(lexJs(used).masked), name + ' 要實際引用裸名 stripCssComments、不是只匯入不用')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
