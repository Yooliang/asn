import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, boundText, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 boundText 共用出口：真程式碼命中且原文逐字對上才算', () => {
  assert.equal(boundText("var link = document.getElementById('skin-aero')", /var link = document\.getElementById\(/, "var link = document.getElementById('skin-aero')"), true)
  assert.equal(boundText("const s = \"var link = document.getElementById('skin-aero')\"", /var link = document\.getElementById\(/, 'var link'), false)
  assert.equal(boundText("// var link = document.getElementById('skin-aero')", /var link = document\.getElementById\(/, 'var link'), false)
  assert.equal(boundText('var link = document.getElementById(other)', /var link = document\.getElementById\(/, "var link = document.getElementById('skin-aero')"), false)
  assert.equal(boundText('nothing here', /var link/, 'var link'), false)
})

test('#5657 boundText 已遷三支守門走共用出口、本地定義不再存在', () => {
  for (const name of ['token-radius-aero-2105', 'token-spacing-aero-2105', 'token-spacing-mobile-page-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bboundText\b[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 boundText')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('boundText'), name + ' 匯入清單要有裸名 boundText、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'boundText'"), name + ' 的 BANNED_NAMES 那行要釘住 boundText')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('boundText'), name + ' 不得在匯入行之外綁定 boundText')
  }
})
