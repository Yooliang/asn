import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tokenPropertyRegistrations } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 tokenPropertyRegistrations 共用出口：尺度變數的 @property 登記逐一列出', () => {
  assert.deepEqual(tokenPropertyRegistrations('@property --radius-1{syntax:"<length>"}'), ['--radius-1'])
  assert.deepEqual(tokenPropertyRegistrations('@property --sp-1{} @property --sp-2{} @property --sp-3{} @property --sp-4{} @property --sp-5{}'), ['--sp-1', '--sp-2', '--sp-3', '--sp-4', '--sp-5'])
  assert.deepEqual(tokenPropertyRegistrations('@PROPERTY --SP-3{} .a{} @property --sp-5{}'), ['--SP-3', '--sp-5'])
  assert.deepEqual(tokenPropertyRegistrations('.a{color:red}@property --sp-1{};.b{}@property --radius-1{}'), ['--sp-1', '--radius-1'])
  assert.deepEqual(tokenPropertyRegistrations(''), [])
})

test('#5657 tokenPropertyRegistrations 共用出口：非尺度變數、邊界字元與註解字串裡的不列', () => {
  assert.deepEqual(tokenPropertyRegistrations('@property --sp-15{} @property --sp-0{} @property --sp-6{} @property --radius-2{} @property --radius-1-foo{} @property --radius-12{} @property --brand{}'), [])
  assert.deepEqual(tokenPropertyRegistrations('/* @property --sp-1{} */ .a{content:"@property --sp-2"}'), [])
  assert.deepEqual(tokenPropertyRegistrations('x@property --sp-1{}'), [])
})

test('#5657 已用二十三支 radius 守門走共用 tokenPropertyRegistrations、本地定義不再存在', () => {
  const names = ['token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-aero-2105', 'token-radius-ask-box-2105', 'token-radius-chat-media-2105', 'token-radius-choice-card-2105', 'token-radius-group-2105', 'token-radius-kit-2105', 'token-radius-launch-stage-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-mobile-page-2105', 'token-radius-modern-2105', 'token-radius-parts-2105', 'token-radius-relogin-drawer-2105', 'token-radius-shared-look-2105', 'token-radius-site-official-sub-2105', 'token-radius-skin-common-2105', 'token-radius-style-base-2105', 'token-radius-style-settings-2105', 'token-radius-style-shell-2105', 'token-radius-update-panel-2105', 'token-radius-voice-screen-2105']
  assert.equal(names.length, 23)
  assert.equal(new Set(names).size, names.length)
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\btokenPropertyRegistrations\b[^}]*\}\s*from\s*(['"]) {37}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-radius-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.tokenPropertyRegistrations\\b').test(masked)) return true
      if (m[1].startsWith('{') && /tokenProperty(?:Registrations|\\u[0-9a-fA-F]{4}egistrations)|['"]tokenPropertyRegistrations['"]/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-radius-scan-2105/.test(source) && /\btokenPropertyRegistrations\s*\(/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 tokenPropertyRegistrations 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\btokenPropertyRegistrations\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan helper 匯入 tokenPropertyRegistrations')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('tokenPropertyRegistrations'), name + ' 匯入清單要有裸名 tokenPropertyRegistrations、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\btokenPropertyRegistrations\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(/^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('tokenPropertyRegistrations') && maskedNames[rawNames.indexOf('tokenPropertyRegistrations')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 tokenPropertyRegistrations、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('tokenPropertyRegistrations'), name + ' 不得在匯入行之外綁定 tokenPropertyRegistrations')
    const tokens = lexJs(source).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'tokenPropertyRegistrations' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false), name + ' 要實際呼叫裸名 tokenPropertyRegistrations、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
