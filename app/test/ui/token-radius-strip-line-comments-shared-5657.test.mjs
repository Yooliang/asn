import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, stripLineComments } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 stripLineComments 共用出口：行註釋拿掉、網址的雙斜線不誤殺', () => {
  assert.equal(stripLineComments('a // comment\nb'), 'a \nb')
  assert.equal(stripLineComments('// whole line\nkeep'), '\nkeep')
  assert.equal(stripLineComments('https://example.com/x // c'), 'https:\u0001\u0001example.com/x ')
  assert.equal(stripLineComments('a /* block */ b'), 'a /* block */ b')
})

test('#5657 stripLineComments 已遷守門走共用出口、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  const guards = guardsImporting('stripLineComments', 'js-import-guard-2105')
  assert.deepEqual(strayLocals('stripLineComments'), [], '沒走共用 stripLineComments、自己又寫一份：改回本地定義，或新守門沒接共用出口')
  assert.ok(guards.length >= 4, `只掃到 ${guards.length} 支匯入 stripLineComments 的守門，至少要 4 支`)
  for (const name of guards) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bstripLineComments\b[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 stripLineComments')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('stripLineComments'), name + ' 匯入清單要有裸名 stripLineComments、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('stripLineComments'), name + ' 的 BANNED_NAMES 那行要釘住 stripLineComments')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('stripLineComments'), name + ' 不得在匯入行之外綁定 stripLineComments')
  }
})
