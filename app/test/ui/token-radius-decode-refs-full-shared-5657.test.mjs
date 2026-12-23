import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeRefsFull } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 radius decodeRefsFull 共用出口：百分比雙層、數字與具名實體與原本地版逐字等價', () => {
  assert.equal(decodeRefsFull('%6caunch%2ecss'), 'launch.css')
  assert.equal(decodeRefsFull('%252e'), '.')
  assert.equal(decodeRefsFull('&#97;&#x62;&period;css'), 'ab.css')
  assert.equal(decodeRefsFull('&colon;&percnt;'), ':%')
  assert.equal(decodeRefsFull('a&Tab;b&NewLine;c'), 'abc')
  assert.equal(decodeRefsFull('&quot;a&quot;'), '&quot;a&quot;')
  assert.equal(decodeRefsFull('launch&hyphen;stage.css'), 'launch-stage.css')
  assert.equal(decodeRefsFull('launch\\u{2d}stage.css'), 'launch-stage.css')
  assert.equal(decodeRefsFull('plain'), 'plain')
})

test('#5657 radius decodeRefsFull 共用出口：atob、字元碼、拼接、join 與反轉還原', () => {
  assert.equal(decodeRefsFull("atob('bGF1bmNo')"), 'launch')
  assert.equal(decodeRefsFull('String.fromCharCode(97,98)'), 'ab')
  assert.equal(decodeRefsFull('fromCodePoint(99)'), 'c')
  assert.equal(decodeRefsFull("'lau'+'nch'"), "'launch'")
  assert.equal(decodeRefsFull("['la','unch'].join('')"), 'launch')
  assert.equal(decodeRefsFull("'hcnual'.split('').reverse().join('')"), 'launch')
  assert.equal(decodeRefsFull('\\u006c\\x61unch'), 'launch')
})

test('#5657 radius decodeRefsFull 共用出口：變數字串值代回原文', () => {
  assert.ok(decodeRefsFull("const x='launch'; x").includes("const 'launch'='launch'; 'launch'"))
  assert.ok(decodeRefsFull("let y='lau'; y+='nch'; y").includes("'launch'"))
})

test('#5657 radius decodeRefsFull 已遷一支守門走共用出口、本地定義不再存在', () => {
  const names = ['token-radius-launch-stage-2105']
  assert.equal(new Set(names).size, names.length)
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => { const source = fs.readFileSync(path.join(here, file), 'utf8'); return /import\s*\{[^}]*\bdecodeRefsFull\b[^}]*\}\s*from\s*['"]\.\.\/helpers\/token-radius-scan-2105\.mjs['"];?/.test(source) || (/from\s*['"]\.\.\/helpers\/token-radius-scan-2105\.mjs['"]/.test(source) && /\bdecodeRefsFull\b/.test(source)) || (/import\s*\(\s*['"]\.\.\/helpers\/token-radius-scan-2105\.mjs['"]\s*\)/.test(source) && /\bdecodeRefsFull\b/.test(source)) }).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 decodeRefsFull 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeRefsFull\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 decodeRefsFull')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeRefsFull'), name + ' 匯入清單要有裸名 decodeRefsFull、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    const maskedImportAt = maskedLines.findIndex(line => /^import \{[^}]*\bdecodeRefsFull\b[^}]*\} from /.test(line))
    assert.ok(maskedImportAt >= 0 && lines[maskedImportAt] === importLine, name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedAt = maskedLines.findIndex(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedAt >= 0, name + ' BANNED_NAMES 要是真宣告、不是註解或字串裡的同形行')
    const bannedLine = lines[bannedAt]
    assert.ok(bannedLine && bannedLine.includes("'decodeRefs'") && bannedLine.includes("'decodeRefsFull'"), name + ' 的 BANNED_NAMES 那行要釘住 decodeRefs 與 decodeRefsFull')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('decodeRefsFull'), name + ' 不得在匯入行之外綁定 decodeRefsFull')
    assert.ok(!bound.has('decodeRefs'), name + ' 不得再綁定本地 decodeRefs')
    const used = lines.filter(line => line !== importLine && line !== bannedLine).join('\n')
    assert.ok(/(?<![\w$.])decodeRefsFull\s*\(/.test(lexJs(used).masked), name + ' 要實際呼叫裸名 decodeRefsFull、不是只匯入不用')
  }
})

test('#5657 CRLF 與 unicode 行分隔：守門檔切行不留殘字、匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\u2028b\u2029c\rd'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
