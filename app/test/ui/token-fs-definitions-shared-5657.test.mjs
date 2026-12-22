import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fsDefinitions } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 fsDefinitions 共用出口：--fs-1 到 --fs-4 定義逐一列出、值去空白，範圍外不列', () => {
  assert.deepEqual(fsDefinitions(':root{--fs-1:12px;--fs-2: 14px ;--fs-5:99px;--xfs-1:1px} .a{--fs-3:16px}'), [{ token: '--fs-1', value: '12px' }, { token: '--fs-2', value: '14px' }, { token: '--fs-3', value: '16px' }])
  assert.deepEqual(fsDefinitions('.a{--FS-1:12px}'), [])
  assert.deepEqual(fsDefinitions('.a--fs-1:hover{color:red}'), [])
  assert.deepEqual(fsDefinitions(''), [])
})

test('#5657 fsDefinitions 共用出口：註解與字串裡的假定義不算，@property 初始值算', () => {
  assert.deepEqual(fsDefinitions('/* --fs-1:99px; */ .a{content:"--fs-2:99px";--fs-4:18px}'), [{ token: '--fs-4', value: '18px' }])
  assert.deepEqual(fsDefinitions('/*}--fs-1:9px*/.a{content:"}--fs-2:9px"}'), [])
  assert.deepEqual(fsDefinitions('@property --fs-2 { syntax: "<length>"; inherits: false; initial-value: 14px; } @property --sp-1 { initial-value: 4px; }'), [{ token: '--fs-2', value: '14px' }])
  assert.deepEqual(fsDefinitions('@property --fs-1 { syntax: "<length>"; } :root{--fs-3:16px}'), [{ token: '--fs-3', value: '16px' }, { token: '--fs-1', value: '' }])
})

test('#5657 已用二十二支 font 守門走共用 fsDefinitions、本地定義不再存在', () => {
  const names = ['token-font-about-panel-2105', 'token-font-account-card-2105', 'token-font-aero-2105', 'token-font-ask-box-2105', 'token-font-chat-media-2105', 'token-font-choice-card-2105', 'token-font-group-2105', 'token-font-kit-2105', 'token-font-launch-stage-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-modern-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-style-base-2105', 'token-font-style-settings-2105', 'token-font-style-shell-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105']
  assert.equal(names.length, 22)
  assert.equal(new Set(names).size, names.length)
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bfsDefinitions\b[^}]*\}\s*from\s*(['"]) {53}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-font-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.fsDefinitions\\b').test(masked)) return true
      if (m[1].startsWith('{') && /fsDef(?:initions|\\u[0-9a-fA-F]{4}nitions)|['"]fsDefinitions['"]/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-font-scan-2105/.test(source) && /\bfsDefinitions\s*\(/.test(masked)
  }
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => usesShared(fs.readFileSync(path.join(here, file), 'utf8'))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 fsDefinitions 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bfsDefinitions\b[^}]*\} from '\.\.\/helpers\/token-font-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 font scan helper 匯入 fsDefinitions')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('fsDefinitions'), name + ' 匯入清單要有裸名 fsDefinitions、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bfsDefinitions\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedLines = maskedLines.map((line, i) => [line, i]).filter(([line]) => line.startsWith('const BANNED_NAMES ='))
    assert.equal(bannedLines.length, 1, name + ' BANNED_NAMES 真宣告恰一處、shadow 宣告不算')
    const bannedAt = bannedLines[0][1]
    assert.ok(/^const BANNED_NAMES = (?:Object\.freeze\()?\[[^\]]*\]\)?;?$/.test(maskedLines[bannedAt]), name + ' BANNED_NAMES 要是陣列宣告、字串或同行第二宣告不算釘住')
    const bannedLine = lines[bannedAt]
    const rawNames = [...bannedLine.matchAll(/'([^']*)'/g)].map(m => m[1])
    const maskedNames = [...maskedLines[bannedAt].matchAll(/'([^']*)'/g)].map(m => m[1])
    assert.ok(rawNames.length === maskedNames.length && rawNames.includes('fsDefinitions') && maskedNames[rawNames.indexOf('fsDefinitions')].trim() === '', name + ' 的 BANNED_NAMES 陣列裡要真釘住 fsDefinitions、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('fsDefinitions'), name + ' 不得在匯入行之外綁定 fsDefinitions')
    const tokens = lexJs(source).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'fsDefinitions' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false), name + ' 要實際呼叫裸名 fsDefinitions、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
