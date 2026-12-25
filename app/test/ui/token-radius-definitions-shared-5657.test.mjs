import { test } from 'node:test'
import assert from 'node:assert/strict'
import { radiusDefinitions } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 radiusDefinitions 共用出口：--radius-1 定義與 @property 登記逐一列出', () => {
  assert.deepEqual(radiusDefinitions(':root{--radius-1:4px}'), [{ token: '--radius-1', value: '4px' }])
  assert.deepEqual(radiusDefinitions(':root{--radius-1: 9px ;--radius-1:10px}'), [{ token: '--radius-1', value: '9px' }, { token: '--radius-1', value: '10px' }])
  assert.deepEqual(radiusDefinitions('@property --radius-1{syntax:"<length>";initial-value:7px}'), [{ token: '--radius-1', value: '7px' }])
  assert.deepEqual(radiusDefinitions('@property --radius-1{}'), [{ token: '--radius-1', value: '' }])
  assert.deepEqual(radiusDefinitions('@PROPERTY --radius-1{initial-value:3px}'), [{ token: '--radius-1', value: '3px' }])
  assert.deepEqual(radiusDefinitions('@property --radius-1{initial-value:7px}:root{--radius-1:4px}'), [{ token: '--radius-1', value: '4px' }, { token: '--radius-1', value: '7px' }])
  assert.deepEqual(radiusDefinitions(''), [])
})

test('#5657 radiusDefinitions 共用出口：非 --radius-1、邊界字元與註解字串裡的不列', () => {
  assert.deepEqual(radiusDefinitions('.a{--radius-10:9px;--radius-1-foo:9px;--RADIUS-1:9px;--sp-1:4px}'), [])
  assert.deepEqual(radiusDefinitions('/* --radius-1:9px */ .a{content:"--radius-1:9px"}'), [])
  assert.deepEqual(radiusDefinitions('x--radius-1:9px'), [])
  assert.deepEqual(radiusDefinitions('@property --radius-10{initial-value:9px}'), [])
})

test('#5657 已用 radius 守門走共用 radiusDefinitions、本地定義不再存在', () => {
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bradiusDefinitions\b[^}]*\}\s*from\s*(['"]) {37}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-radius-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.radiusDefinitions\\b').test(masked)) return true
      if (m[1].startsWith('{') && /radiusDefinitions|radius\\u[0-9a-fA-F]{4}efinitions|['"]radiusDefinitions['"]/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-radius-scan-2105/.test(source) && /\bradiusDefinitions\s*\(/.test(masked)
  }
  const names = [...tokenGuards()].filter(([, source]) => usesShared(source)).map(([name]) => name)
  assert.ok(names.length >= 23, `掃到 ${names.length} 支守門走共用 radiusDefinitions，不該少於 23 支`)
  assert.deepEqual(strayLocals('radiusDefinitions'), [], '守門不得再有本地 radiusDefinitions')
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bradiusDefinitions\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan helper 匯入 radiusDefinitions')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('radiusDefinitions'), name + ' 匯入清單要有裸名 radiusDefinitions、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bradiusDefinitions\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    assert.ok((bannedNamesOf(source) ?? []).includes('radiusDefinitions'), name + ' 的 BANNED_NAMES 陣列裡要真釘住 radiusDefinitions、尾註假釘不算')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('radiusDefinitions'), name + ' 不得在匯入行之外綁定 radiusDefinitions')
    const tokens = lexJs(source).tokens
    assert.ok(tokens.some((token, i) => token.kind === 'name' && token.value === 'radiusDefinitions' && tokens[i - 1]?.value !== '.' && tokens[i - 1]?.value !== '?.' && tokens[i + 1]?.value === '(' && tokens[i + 1]?.method === false), name + ' 要實際呼叫裸名 radiusDefinitions、物件鍵或成員名不算引用')
  }
})

test('#5657 CRLF 與行分隔符：守門檔切行不留殘字，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c\u2029d\ne'), ['a', 'b', 'c', 'd', 'e'])
})
