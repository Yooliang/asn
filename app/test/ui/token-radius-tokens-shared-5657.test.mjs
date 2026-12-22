import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RADIUS_TOKENS } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const BANNED_DECL = /^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/

test('#5657 BANNED_NAMES 宣告形狀：同行第二宣告與巢狀陣列不算釘住', () => {
  assert.ok(BANNED_DECL.test("const BANNED_NAMES = ['          ', '             ']"))
  assert.ok(BANNED_DECL.test("const BANNED_NAMES = Object.freeze(['             ']);"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['     ']; const Y = ['             ']"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['     ', ['             ']]"))
})

test('#5657 RADIUS_TOKENS 共用出口：只有 --radius-1 一個 token、值 4px', () => {
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
  assert.deepEqual(Object.keys(RADIUS_TOKENS), ['--radius-1'])
  assert.equal(RADIUS_TOKENS['--radius-1'], '4px')
  assert.equal(RADIUS_TOKENS['--radius-2'], undefined)
})

test('#5657 RADIUS_TOKENS 共用出口：凍結、改值與加 token 都丟錯', () => {
  assert.equal(Object.isFrozen(RADIUS_TOKENS), true)
  assert.throws(() => { RADIUS_TOKENS['--radius-1'] = '9px' }, TypeError)
  assert.throws(() => { RADIUS_TOKENS['--radius-2'] = '8px' }, TypeError)
  assert.deepEqual(RADIUS_TOKENS, { '--radius-1': '4px' })
})

test('#5657 已用二十二支 radius 守門走共用 RADIUS_TOKENS、本地定義不再存在', () => {
  const names = ['token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-aero-2105', 'token-radius-ask-box-2105', 'token-radius-chat-media-2105', 'token-radius-choice-card-2105', 'token-radius-group-2105', 'token-radius-kit-2105', 'token-radius-launch-stage-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-mobile-page-2105', 'token-radius-modern-2105', 'token-radius-parts-2105', 'token-radius-relogin-drawer-2105', 'token-radius-shared-look-2105', 'token-radius-skin-common-2105', 'token-radius-style-base-2105', 'token-radius-style-settings-2105', 'token-radius-style-shell-2105', 'token-radius-update-panel-2105', 'token-radius-voice-screen-2105']
  assert.equal(names.length, 22)
  assert.equal(new Set(names).size, names.length)
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bRADIUS_TOKENS\b[^}]*\}\s*from\s*(['"]) {37}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-radius-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.RADIUS_TOKENS\\b').test(masked)) return true
      if (m[1].startsWith('{') && /RADIUS/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-radius-scan-2105/.test(source) && /\bRADIUS_TOKENS\b/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 RADIUS_TOKENS 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bRADIUS_TOKENS\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 radius scan helper 匯入 RADIUS_TOKENS')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('RADIUS_TOKENS'), name + ' 匯入清單要有裸名 RADIUS_TOKENS、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bRADIUS_TOKENS\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(BANNED_DECL.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('RADIUS_TOKENS') && maskedNames[rawNames.indexOf('RADIUS_TOKENS')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 RADIUS_TOKENS、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('RADIUS_TOKENS'), name + ' 不得在匯入行之外綁定 RADIUS_TOKENS')
    const tokens = lexJs(rest).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'RADIUS_TOKENS' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && ['[', ')', ','].includes(tokens[i + 1]?.value)), name + ' 要在匯入行外實際引用裸名 RADIUS_TOKENS、字串或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
