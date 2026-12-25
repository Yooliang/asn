import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cssUnescaped } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const pinsImport = (lines, importLine) => {
  const pin = lines.map(line => /^const (\w+) = "(.*)"$/.exec(line)).find(m => m?.[2] === importLine)
  return Boolean(pin) && lines.some(line => line.startsWith('const EXACT_IMPORTS = ') && new RegExp(`\\b${pin[1]}\\b`).test(line))
}

test('#5657 cssUnescaped 共用出口：遮註解與字串並解 CSS 跳脫，與原本地版等價，工廠行逐字釘住', () => {
  const helper = fs.readFileSync(path.join(here, '../helpers/token-font-page-2105.mjs'), 'utf8')
  assert.ok(splitLines(helper).includes('export const cssUnescaped = css => cssEscapeDecode(maskCommentsAndStrings(css))'), 'cssUnescaped 工廠行要逐字釘住')
  assert.equal(cssUnescaped(String.raw`.a{\7a oom:2}`), '.a{zoom:2}')
  assert.equal(cssUnescaped(String.raw`@\69mport 'x.css';`), "@import '     ';")
  assert.equal(cssUnescaped('.a{content:"zoom:2"}'), '.a{content:"      "}')
  assert.equal(cssUnescaped('/*zoom:2*/.a{color:red}'), '          .a{color:red}')
})

test('#5657 cssUnescaped 已遷 font 守門走共用出口、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const guards = guardsImporting('cssUnescaped', 'token-font-page-2105')
  assert.deepEqual(strayLocals('cssUnescaped'), [], '沒走共用 cssUnescaped、自己又寫一份：改回本地定義，或新守門沒接共用出口')
  assert.ok(guards.length >= 2, `只掃到 ${guards.length} 支匯入 cssUnescaped 的守門，至少要 2 支`)
  for (const name of guards) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bcssUnescaped\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 cssUnescaped')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('cssUnescaped'), name + ' 匯入清單要有裸名 cssUnescaped、不准別名頂替')
    assert.ok(pinsImport(lines, importLine), name + ' 的 EXACT_IMPORTS 要逐字釘住這一行匯入')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('cssUnescaped'), name + ' 的 BANNED_NAMES 那行要釘住 cssUnescaped')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('cssUnescaped'), name + ' 不得在匯入行之外綁定 cssUnescaped')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
