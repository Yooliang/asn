import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { propertyInitialValues } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 propertyInitialValues 共用出口：@property 的 initial-value 逐筆取出、缺值回 null', () => {
  assert.deepEqual(propertyInitialValues('@property --radius-1 { syntax: "<length>"; inherits: false; initial-value: 9px; }'), [{ name: '--radius-1', value: '9px' }])
  assert.deepEqual(propertyInitialValues('@property --x { syntax: "*"; }'), [{ name: '--x', value: null }])
  assert.deepEqual(propertyInitialValues('@property --x { initial-value: 1px; initial-value: 2px }'), [{ name: '--x', value: '1px' }, { name: '--x', value: '2px' }])
  assert.deepEqual(propertyInitialValues('@PROPERTY --x{INITIAL-VALUE: 3px}'), [{ name: '--x', value: '3px' }])
})

test('#5657 propertyInitialValues 共用出口：註解與字串內的假 @property／initial-value 不算', () => {
  assert.deepEqual(propertyInitialValues('/* @property --x { initial-value: 1px } */ .a{color:red}'), [])
  assert.deepEqual(propertyInitialValues('@property --x { content: "initial-value: 9px"; }'), [{ name: '--x', value: null }])
  assert.deepEqual(propertyInitialValues('.a{--x:1px}'), [])
})

test('#5657 已遷守門走共用 propertyInitialValues、本地定義不再存在', () => {
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bpropertyInitialValues\b[^}]*\}\s*from\s*(['"]) {53}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-spacing-relogin-drawer-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.propertyInitialValues\\b').test(masked)) return true
      if (m[1].startsWith('{') && /propertyInitial(?:Values|\\u[0-9a-fA-F]{4}alues)|['"]propertyInitialValues['"]/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-spacing-relogin-drawer-scan-2105/.test(source) && /\bpropertyInitialValues\s*\(/.test(masked)
  }
  const names = [...new Set([...guardsImporting('propertyInitialValues', 'token-spacing-relogin-drawer-scan-2105'), ...[...tokenGuards()].filter(([, source]) => usesShared(source)).map(([guard]) => guard)])].sort()
  assert.ok(names.length >= 15, `已遷守門至少 15 支，只掃到 ${names.length} 支`)
  assert.deepEqual(strayLocals('propertyInitialValues'), [], '守門不得自己寫一份 propertyInitialValues，要走共用')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bpropertyInitialValues\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 spacing scan helper 匯入 propertyInitialValues')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('propertyInitialValues'), name + ' 匯入清單要有裸名 propertyInitialValues、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bpropertyInitialValues\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    assert.ok((bannedNamesOf(source) ?? []).includes('propertyInitialValues'), name + ' 的 BANNED_NAMES 陣列裡要真釘住 propertyInitialValues、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('propertyInitialValues'), name + ' 不得在匯入行之外綁定 propertyInitialValues')
    const tokens = lexJs(source).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'propertyInitialValues' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false), name + ' 要實際呼叫裸名 propertyInitialValues、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
  assert.deepEqual(splitLines('a\u2028b'), ['a', 'b'])
})
