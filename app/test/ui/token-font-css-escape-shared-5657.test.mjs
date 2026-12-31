import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boundNames, cssEscapeDecode, cssUnescapeStrict, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const PINNED = { 'token-font-account-card-2105': 'cssEscapeDecode', 'token-font-launch-stage-2105': 'cssEscapeDecode', 'token-font-modern-2105': 'cssUnescapeStrict' }
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const migrated = (name, helper) => {
  const lines = splitLines(tokenGuards().get(name))
  const importLine = lines.find(line => new RegExp(`^import \\{[^}]*\\b${helper}\\b[^}]*\\} from '\\.\\./helpers/js-import-guard-2105\\.mjs'$`).test(line))
  assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 ' + helper)
  const bare = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
  assert.ok(bare.includes(helper), name + ' 匯入清單要有裸名 ' + helper + '、不准別名頂替')
  const banned = bannedNamesOf(lines.join('\n')) ?? []
  assert.ok(banned.includes(helper), name + ' 的 BANNED_NAMES 那行要釘住 ' + helper)
  const rest = lines.filter(line => line !== importLine).join('\n')
  assert.ok(!boundNames(lexJs(rest).tokens).has(helper), name + ' 不得在匯入行之外綁定 ' + helper)
}

test('#5657 cssEscapeDecode 共用出口：兩段式解碼、碼點夾上限，與原本地版等價', () => {
  assert.equal(cssEscapeDecode(String.raw`\41`), 'A')
  assert.equal(cssEscapeDecode(String.raw`\-fs\-1`), '-fs-1')
  assert.equal(cssEscapeDecode(String.raw`\ffffff`), '\u{10FFFF}')
  assert.equal(cssEscapeDecode(String.raw`\110000`), '\u{10FFFF}')
  assert.equal(cssEscapeDecode(String.raw`\5c 41`), '41')
  assert.equal(cssEscapeDecode('a\\\nb'), 'a\nb')
  assert.equal(cssEscapeDecode('a\\\r\nb'), 'a\r\nb')
})

test('#5657 cssUnescapeStrict 共用出口：續行消失、無效碼點換 U+FFFD，與原本地版等價', () => {
  assert.equal(cssUnescapeStrict(String.raw`\41`), 'A')
  assert.equal(cssUnescapeStrict(String.raw`\-fs\-1`), '-fs-1')
  assert.equal(cssUnescapeStrict(String.raw`\ffffff`), '\uFFFD')
  assert.equal(cssUnescapeStrict(String.raw`\0`), '\uFFFD')
  assert.equal(cssUnescapeStrict(String.raw`\d800`), '\uFFFD')
  assert.equal(cssUnescapeStrict(String.raw`\5c 41`), String.raw`\41`)
  assert.equal(cssUnescapeStrict('a\\\nb'), 'ab')
  assert.equal(cssUnescapeStrict('a\\\r\nb'), 'ab')
})

test('#5657 已遷 font 守門走共用強變體出口、本地定義不再存在', () => {
  const users = Object.fromEntries(['cssEscapeDecode', 'cssUnescapeStrict'].map(helper => [helper, guardsImporting(helper, 'js-import-guard-2105')]))
  assert.ok(users.cssEscapeDecode.length >= 2, `掃到 ${users.cssEscapeDecode.length} 支守門走共用 cssEscapeDecode，不該少於 2 支`)
  assert.ok(users.cssUnescapeStrict.length >= 1, `掃到 ${users.cssUnescapeStrict.length} 支守門走共用 cssUnescapeStrict，不該少於 1 支`)
  for (const helper of Object.keys(users)) assert.deepEqual(strayLocals(helper), [], '守門不得再有本地 ' + helper)
  const entries = [...Object.entries(PINNED), ...Object.entries(users).flatMap(([helper, names]) => names.filter(name => !(name in PINNED)).map(name => [name, helper]))]
  assert.ok(entries.length >= 3, `掃到 ${entries.length} 支守門走共用強變體出口，不該少於 3 支`)
  for (const [name, helper] of entries) migrated(name, helper)
})

test('#5657 探針切行吃 CRLF、別名頂替與內層遮蔽都擋得住', () => {
  assert.deepEqual(splitLines("import { cssEscapeDecode } from '../helpers/js-import-guard-2105.mjs'\r\nconst x = 1\r\n"), ["import { cssEscapeDecode } from '../helpers/js-import-guard-2105.mjs'", 'const x = 1', ''])
  const aliasLine = "import { cssEscapeDecode as ced } from '../helpers/js-import-guard-2105.mjs'"
  const bare = aliasLine.slice(aliasLine.indexOf('{') + 1, aliasLine.indexOf('}')).split(',').map(part => part.trim())
  assert.ok(!bare.includes('cssEscapeDecode'))
  assert.ok(boundNames(lexJs('const f = cssEscapeDecode => cssEscapeDecode').tokens).has('cssEscapeDecode'))
  assert.ok(!boundNames(lexJs('const f = x => cssEscapeDecode(x)').tokens).has('cssEscapeDecode'))
})
