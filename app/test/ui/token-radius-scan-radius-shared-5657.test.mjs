import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanRadius } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 scanRadius 共用出口：圓角與間距宣告分流、寫死 px 與 token 使用判定', () => {
  const mixed = scanRadius('.a{border-radius:4px;padding:8px}')
  assert.deepEqual(mixed.decls, [{ prop: 'border-radius', value: '4px' }, { prop: 'padding', value: '8px' }])
  assert.deepEqual(mixed.radius.map(d => d.prop), ['border-radius'])
  assert.deepEqual(mixed.spacing.map(d => d.prop), ['padding'])
  assert.deepEqual(mixed.px.map(d => d.px), ['4px'])
  assert.deepEqual(mixed.spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(mixed.exact.map(d => d.px), ['4px'])
  assert.equal(mixed.tokenUses, 0)
  const token = scanRadius('.a{border-radius:var(--radius-1);margin:var(--sp-2)}')
  assert.deepEqual(token.px, [])
  assert.deepEqual(token.spacingPx, [])
  assert.equal(token.tokenUses, 1)
  assert.equal(scanRadius('.a{border-radius:VAR( --radius-1 )}').tokenUses, 1)
  assert.equal(scanRadius('.a{border-radius:var(--radius-10)}').tokenUses, 0)
  const fallback = scanRadius('.a{border-radius:var(--x,7px);gap:3px}')
  assert.deepEqual(fallback.px.map(d => d.px), ['7px'])
  assert.deepEqual(fallback.spacingPx.map(d => d.px), ['3px'])
  assert.deepEqual(fallback.exact, [])
  const spacingFamily = scanRadius('.a{border-spacing:5px;shape-margin:2px}')
  assert.deepEqual(spacingFamily.radius, [])
  assert.deepEqual(spacingFamily.spacingPx.map(d => d.px), ['5px', '2px'])
})

test('#5657 scanRadius 共用出口：註解字串遮罩、前置邊界與非圓角間距宣告不列', () => {
  assert.deepEqual(scanRadius('/* .a{border-radius:9px} */ .b{content:"border-radius:9px"}').decls, [])
  assert.deepEqual(scanRadius('.a{xborder-radius:9px;color:red;width:10px}').decls, [])
  const clip = scanRadius('.a{clip-path:inset(0 round 6px)}')
  assert.deepEqual(clip.radius.map(d => d.prop), ['clip-path'])
  assert.deepEqual(clip.px.map(d => d.px), ['6px'])
  assert.deepEqual(scanRadius('').decls, [])
})

test('#5657 已用四十四支守門走共用 scanRadius、本地定義不再存在', () => {
  const names = ['token-inline-shot-2105', 'token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-aero-2105', 'token-radius-ask-box-2105', 'token-radius-chat-media-2105', 'token-radius-choice-card-2105', 'token-radius-group-2105', 'token-radius-kit-2105', 'token-radius-launch-stage-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-mobile-page-2105', 'token-radius-modern-2105', 'token-radius-parts-2105', 'token-radius-relogin-drawer-2105', 'token-radius-shared-look-2105', 'token-radius-site-official-sub-2105', 'token-radius-skin-common-2105', 'token-radius-style-base-2105', 'token-radius-style-settings-2105', 'token-radius-style-shell-2105', 'token-radius-update-panel-2105', 'token-radius-voice-screen-2105', 'token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-open-wait-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
  assert.equal(names.length, 44)
  assert.equal(new Set(names).size, names.length)
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bscanRadius\b[^}]*\}\s*from\s*(['"]) {37}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-radius-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.scanRadius\\b').test(masked)) return true
      if (m[1].startsWith('{') && /scanRadius|scan\\u[0-9a-fA-F]{4}adius|['"]scanRadius['"]/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-radius-scan-2105/.test(source) && /\bscanRadius\s*\(/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 scanRadius 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bscanRadius\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan helper 匯入 scanRadius')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('scanRadius'), name + ' 匯入清單要有裸名 scanRadius、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bscanRadius\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(/^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('scanRadius') && maskedNames[rawNames.indexOf('scanRadius')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 scanRadius、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('scanRadius'), name + ' 不得在匯入行之外綁定 scanRadius')
    const tokens = lexJs(source).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'scanRadius' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false), name + ' 要實際呼叫裸名 scanRadius、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
