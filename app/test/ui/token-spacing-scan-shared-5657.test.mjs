import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scan } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const BANNED_DECL = /^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/

test('#5657 BANNED_NAMES 宣告形狀：同行第二宣告與巢狀陣列不算釘住', () => {
  assert.ok(BANNED_DECL.test("const BANNED_NAMES = ['    ', '             ']"))
  assert.ok(BANNED_DECL.test("const BANNED_NAMES = Object.freeze(['             ']);"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['     '], scanPin = ['    ']"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['     ']; const Y = ['             ']"))
  assert.ok(!BANNED_DECL.test("const BANNED_NAMES = ['     ', ['             ']]"))
})

test('#5657 scan 共用出口：間距宣告、寫死 px 與 exact 尺度分流', () => {
  assert.deepEqual(scan('.a{padding:8px;margin:var(--sp-2)}'), { decls: [{ prop: 'padding', value: '8px' }, { prop: 'margin', value: 'var(--sp-2)' }], px: [{ prop: 'padding', value: '8px', px: '8px' }], exact: [{ prop: 'padding', value: '8px', px: '8px' }], tokenUses: 1 })
  const odd = scan('.a{padding:7px;gap:var(--sp-1) var(--sp-3)}')
  assert.deepEqual(odd.px.map(d => d.px), ['7px'])
  assert.deepEqual(odd.exact, [])
  assert.equal(odd.tokenUses, 2)
  assert.deepEqual(scan(''), { decls: [], px: [], exact: [], tokenUses: 0 })
})

test('#5657 scan 共用出口：註解裡的宣告不列、fallback 與間接自訂屬性的 px 列出', () => {
  assert.deepEqual(scan('/* .a{padding:8px} */ .b{margin:0}').px, [])
  assert.deepEqual(scan('.a{padding:var(--x,8px)}').exact.map(d => d.px), ['8px'])
  assert.deepEqual(scan(':root{--pad:8px}.a{padding:var(--pad)}').px, [{ prop: 'padding', value: 'var(--pad)', px: '8px', via: '--pad' }])
})

test('#5657 已用二十四支守門走共用 scan、本地定義不再存在', () => {
  const names = ['token-inline-shot-2105', 'token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-choice-card-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-mobile-page-2105', 'token-spacing-modern-2105', 'token-spacing-open-wait-2105', 'token-spacing-parts-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
  assert.equal(names.length, 24)
  assert.equal(new Set(names).size, names.length)
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bscan\b[^}]*\}\s*from\s*(['"]) {53}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-spacing-relogin-drawer-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.scan\\b').test(masked)) return true
      if (m[1].startsWith('{') && /(?:^|[{,\s])scan(?:\s*[,}]|\s+as\b)|['"]scan['"]|\\u[0-9a-fA-F]{4}can\b|\bscan\\u[0-9a-fA-F]{4}/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-spacing-relogin-drawer-scan-2105/.test(source) && /\bscan\s*\(/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 scan 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bscan\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 spacing scan helper 匯入 scan')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('scan'), name + ' 匯入清單要有裸名 scan、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bscan\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(BANNED_DECL.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('scan') && maskedNames[rawNames.indexOf('scan')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 scan、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('scan'), name + ' 不得在匯入行之外綁定 scan')
    const tokens = lexJs(source).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'scan' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false), name + ' 要實際呼叫裸名 scan、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
