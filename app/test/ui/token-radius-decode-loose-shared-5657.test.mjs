import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeLooseEntities } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedLineOf, bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 decodeLooseEntities 共用出口：具名實體與原本地版逐字等價', () => {
  assert.equal(decodeLooseEntities('&sol;&bsol;&period;&colon;&percnt;&hyphen;&Tab;&NewLine;&amp;&lt;&gt;&quot;&apos;'), '/\\.:%-\t\n&<>"\'')
  assert.equal(decodeLooseEntities('a&hyphen;b&colon;c'), 'a-b:c')
})

test('#5657 decodeLooseEntities 共用出口：數字實體（十進位／十六進位／大寫 X／省略分號）', () => {
  assert.equal(decodeLooseEntities('&#45;&#x2D;&#X2d;'), '---')
  assert.equal(decodeLooseEntities('--radius&#45;1&#58;9px'), '--radius-1:9px')
  assert.equal(decodeLooseEntities('&#45x'), '-x')
})

test('#5657 decodeLooseEntities 共用出口：未知具名與缺分號具名不解', () => {
  assert.equal(decodeLooseEntities('&unknown;'), '&unknown;')
  assert.equal(decodeLooseEntities('&hyphen'), '&hyphen')
  assert.equal(decodeLooseEntities('plain'), 'plain')
})

test('#5657 decodeLooseEntities 已遷守門走共用出口、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const names = guardsImporting('decodeLooseEntities', 'token-radius-scan-2105')
  assert.deepEqual([...strayLocals('decodeLooseEntities'), ...strayLocals('LOOSE_ENTITIES')], [], '沒走共用 decodeLooseEntities、自己又寫一份：改回本地定義，或新守門沒接共用出口')
  assert.ok(names.length >= 13, `只掃到 ${names.length} 支匯入 decodeLooseEntities 的守門，至少要 13 支`)
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeLooseEntities\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 decodeLooseEntities')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeLooseEntities'), name + ' 匯入清單要有裸名 decodeLooseEntities、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bdecodeLooseEntities\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedIndex = bannedLineOf(source), banned = bannedNamesOf(source) ?? []
    assert.ok(banned.includes('decodeLooseEntities') && banned.includes('LOOSE_ENTITIES'), name + ' 的 BANNED_NAMES 那行要釘住 decodeLooseEntities 與 LOOSE_ENTITIES')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('decodeLooseEntities'), name + ' 不得在匯入行之外綁定 decodeLooseEntities')
    assert.ok(!bound.has('LOOSE_ENTITIES'), name + ' 不得再綁定 LOOSE_ENTITIES')
    const used = lines.filter((line, index) => line !== importLine && index !== bannedIndex).join('\n')
    assert.ok(/\bdecodeLooseEntities\b/.test(lexJs(used).masked), name + ' 要實際引用裸名 decodeLooseEntities、不是只匯入不用')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
