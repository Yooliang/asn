import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FS_ROOT_TOKENS, FS_TOKENS } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const BANNED_DECL = /^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/
const EXPORTS = ['FS_TOKENS', 'FS_ROOT_TOKENS']

test('#5657 BANNED_NAMES 宣告形狀：同行第二宣告與巢狀陣列不算釘住', () => {
  assert.ok(BANNED_DECL.test("const BANNED_NAMES = ['          ', '               ']"))
  assert.ok(BANNED_DECL.test("const BANNED_NAMES = Object.freeze(['          ']);"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['          ']; const Y = ['               ']"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['          ', ['               ']]"))
})

test('#5657 FS_TOKENS 與 FS_ROOT_TOKENS 共用出口：四個 token、值逐一釘住', () => {
  assert.deepEqual(FS_TOKENS, { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
  assert.deepEqual(FS_ROOT_TOKENS, { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
  assert.deepEqual(Object.keys(FS_TOKENS), ['--fs-1', '--fs-2', '--fs-3', '--fs-4'])
  assert.deepEqual(Object.keys(FS_ROOT_TOKENS), ['--fs-1', '--fs-2', '--fs-3', '--fs-4'])
  assert.equal(FS_TOKENS['--fs-5'], undefined)
  assert.equal(FS_ROOT_TOKENS['--fs-5'], undefined)
})

test('#5657 FS_TOKENS 與 FS_ROOT_TOKENS 共用出口：凍結、改值與加 token 都丟錯', () => {
  assert.equal(Object.isFrozen(FS_TOKENS), true)
  assert.equal(Object.isFrozen(FS_ROOT_TOKENS), true)
  assert.throws(() => { FS_TOKENS['--fs-1'] = '99px' }, TypeError)
  assert.throws(() => { FS_ROOT_TOKENS['--fs-5'] = '20px' }, TypeError)
  assert.deepEqual(FS_TOKENS, { '--fs-1': '12px', '--fs-2': '14px', '--fs-3': '16px', '--fs-4': '18px' })
  assert.deepEqual(FS_ROOT_TOKENS, { '--fs-1': '11px', '--fs-2': '12px', '--fs-3': '14px', '--fs-4': '16px' })
})

test('#5657 已用二十二支 font 守門走共用 FS_TOKENS 與 FS_ROOT_TOKENS、本地定義不再存在', () => {
  const names = ['token-font-about-panel-2105', 'token-font-account-card-2105', 'token-font-aero-2105', 'token-font-ask-box-2105', 'token-font-chat-media-2105', 'token-font-choice-card-2105', 'token-font-group-2105', 'token-font-kit-2105', 'token-font-launch-stage-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-modern-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-style-base-2105', 'token-font-style-settings-2105', 'token-font-style-shell-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105']
  assert.equal(names.length, 22)
  assert.equal(new Set(names).size, names.length)
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bFS_(?:ROOT_)?TOKENS\b[^}]*\}\s*from\s*(['"]) {35}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-font-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.FS_(?:ROOT_)?TOKENS\\b').test(masked)) return true
      if (m[1].startsWith('{') && /FS_(?:ROOT_)?TOKENS/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-font-scan-2105/.test(source) && /\bFS_(?:ROOT_)?TOKENS\b/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 FS_TOKENS 或 FS_ROOT_TOKENS 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bFS_TOKENS\b[^}]*\} from '\.\.\/helpers\/token-font-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 font scan helper 匯入 FS_TOKENS')
    const imported = importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim())
    for (const exported of EXPORTS) assert.ok(imported.includes(exported), name + ' 匯入清單要有裸名 ' + exported + '、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bFS_TOKENS\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(BANNED_DECL.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    for (const exported of EXPORTS) assert.ok(rawNames.length === maskedNames.length && rawNames.includes(exported) && maskedNames[rawNames.indexOf(exported)].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 ' + exported + '、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const tokens = lexJs(rest).tokens
    for (const exported of EXPORTS) {
      assert.ok(!boundNames(tokens).has(exported), name + ' 不得在匯入行之外綁定 ' + exported)
      assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === exported && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && ['[', ')', ','].includes(tokens[i + 1]?.value)), name + ' 要在匯入行外實際引用裸名 ' + exported + '、字串或成員名不算引用')
    }
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
