import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FS_ROOT_TOKENS, FS_TOKENS } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const EXPORTS = ['FS_TOKENS', 'FS_ROOT_TOKENS']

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

test('#5657 已用 font 守門走共用 FS_TOKENS 與 FS_ROOT_TOKENS、本地定義不再存在', () => {
  const usesShared = source => {
    const masked = lexJs(source).masked
    if (/import\s*\{[^}]*\bFS_(?:ROOT_)?TOKENS\b[^}]*\}\s*from\s*(['"]) {35}\1;?/.test(masked)) return true
    for (const m of source.matchAll(/import\s*(\{[^}]*\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s*from\s*['"][^'"]*token-font-scan-2105[^'"]*['"]/g)) {
      if (m[2] && new RegExp('\\b' + m[2] + '\\.FS_(?:ROOT_)?TOKENS\\b').test(masked)) return true
      if (m[1].startsWith('{') && /FS_(?:ROOT_)?TOKENS/.test(m[1])) return true
    }
    return /import\s*\(\s*['"][^'"]*token-font-scan-2105/.test(source) && /\bFS_(?:ROOT_)?TOKENS\b/.test(masked)
  }
  const names = [...tokenGuards()].filter(([, source]) => usesShared(source)).map(([name]) => name)
  assert.ok(names.length >= 22, `掃到 ${names.length} 支守門走共用 FS_TOKENS 或 FS_ROOT_TOKENS，不該少於 22 支`)
  for (const exported of EXPORTS) assert.deepEqual(strayLocals(exported), [], '守門不得再有本地 ' + exported)
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bFS_TOKENS\b[^}]*\} from '\.\.\/helpers\/token-font-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 font scan helper 匯入 FS_TOKENS')
    const imported = importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim())
    for (const exported of EXPORTS) assert.ok(imported.includes(exported), name + ' 匯入清單要有裸名 ' + exported + '、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bFS_TOKENS\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    for (const exported of EXPORTS) assert.ok((bannedNamesOf(source) ?? []).includes(exported), name + ' 的 BANNED_NAMES 陣列裡要真釘住 ' + exported + '、尾註假釘不算')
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
