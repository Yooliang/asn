import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { customProps } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 customProps 共用出口：一般定義逐一列出、同名多次定義依序全列', () => {
  assert.deepEqual([...customProps('.a{--pad:8px;--gap:var(--sp-2)} .b{--pad:12px;color:red}').entries()], [['--pad', ['8px', '12px']], ['--gap', ['var(--sp-2)']]])
  assert.deepEqual([...customProps('.a{--pad :  8px  ; --empty:; --novalue}').entries()], [['--pad', ['8px']]])
  assert.deepEqual([...customProps('').entries()], [])
})

test('#5657 customProps 共用出口：@property initial-value 也算定義、沒給 initial-value 不列', () => {
  assert.deepEqual([...customProps('@property --pad{syntax:"<length>";inherits:false;initial-value:8px} .a{--x:1px}').entries()], [['--x', ['1px']], ['--pad', ['8px']]])
  assert.deepEqual([...customProps('.a{--pad:8px} @property --pad{initial-value:12px}').entries()], [['--pad', ['8px', '12px']]])
  assert.deepEqual([...customProps('@property --pad{syntax:"*";inherits:false}').entries()], [])
})

test('#5657 customProps 共用出口：註解與字串裡的假定義不列、跳脫變數名認得出', () => {
  assert.deepEqual([...customProps('.a--pad:hover{color:red}').entries()], [])
  assert.deepEqual([...customProps('/*}--pad:9px*/.a{content:"}--gap:9px"}').entries()], [])
  assert.deepEqual([...customProps('/* .a{--pad:8px} */ .b{content:"--gap:9px";--real:2px}').entries()], [['--real', ['2px']]])
  assert.deepEqual([...customProps(String.raw`.a{--p\61 d:8px;--Pad:4px}`).entries()], [['--pad', ['8px']], ['--Pad', ['4px']]])
})

test('#5657 已用二十三支守門走共用 customProps、本地定義不再存在', () => {
  const names = ['token-radius-aero-2105', 'token-radius-choice-card-2105', 'token-radius-relogin-drawer-2105', 'token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-open-wait-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
  assert.equal(names.length, 23)
  assert.equal(new Set(names).size, names.length)
  const importOnly = ['token-spacing-open-wait-2105']
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bcustomProps\b[^}]*\}\s*from\s*(['"]) {53}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-spacing-relogin-drawer-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.customProps\\b').test(masked)) return true
      if (m[1].startsWith('{') && /custom(?:Props|\\u[0-9a-fA-F]{4}rops)|['"]customProps['"]/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-spacing-relogin-drawer-scan-2105/.test(source) && /\bcustomProps\s*\(/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 customProps 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bcustomProps\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 spacing scan helper 匯入 customProps')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('customProps'), name + ' 匯入清單要有裸名 customProps、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bcustomProps\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(/^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('customProps') && maskedNames[rawNames.indexOf('customProps')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 customProps、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('customProps'), name + ' 不得在匯入行之外綁定 customProps')
    const tokens = lexJs(source).tokens
    const calls = tokens.some((token, i) => token.kind === 'name' && token.value === 'customProps' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false)
    assert.equal(calls, !importOnly.includes(name), name + ' 實際呼叫裸名 customProps 的情形要與登記一致（只有 open-wait 是匯入未呼叫）、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
