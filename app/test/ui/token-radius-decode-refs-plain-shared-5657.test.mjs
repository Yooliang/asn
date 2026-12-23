import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeRefsPlain } from '../helpers/token-radius-scan-2105.mjs'
import { bannedNamesOf, boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 radius decodeRefsPlain 共用出口：百分比與數字實體與原本地版逐字等價', () => {
  assert.equal(decodeRefsPlain('%61ero%2ecss'), 'aero.css')
  assert.equal(decodeRefsPlain('&#97;&#x65;ro&period;css'), 'aero.css')
  assert.equal(decodeRefsPlain('&#x63;&#115;&#115;'), 'css')
  assert.equal(decodeRefsPlain('choice&hyphen;card'), 'choice-card')
  assert.equal(decodeRefsPlain('%252e'), '%2e')
  assert.equal(decodeRefsPlain('%26%2397%3B'), 'a')
  assert.equal(decodeRefsPlain('&#97'), 'a')
  assert.equal(decodeRefsPlain('choice&HYPHEN;card'), 'choice-card')
})

test('#5657 radius decodeRefsPlain 共用出口：JS 跳脫還原、tab 與換行移除', () => {
  assert.equal(decodeRefsPlain('\\u0061\\x65ro'), 'aero')
  assert.equal(decodeRefsPlain('\\u{63}ss'), 'css')
  assert.equal(decodeRefsPlain('\\63 ss'), 'css')
  assert.equal(decodeRefsPlain('a\\-b'), 'a-b')
  assert.equal(decodeRefsPlain('a\tb\nc\rd'), 'abcd')
  assert.equal(decodeRefsPlain('a&Tab;b&NewLine;c'), 'abc')
})

test('#5657 radius decodeRefsPlain 共用出口：超集版才解的寫法不解、判定不漂移', () => {
  assert.equal(decodeRefsPlain('&quot;aero.css&quot;'), '&quot;aero.css&quot;')
  assert.equal(decodeRefsPlain('&apos;aero.css&apos;'), '&apos;aero.css&apos;')
  assert.equal(decodeRefsPlain('&colon;'), '&colon;')
  assert.equal(decodeRefsPlain('&percnt;'), '&percnt;')
  assert.equal(decodeRefsPlain("atob('YWVybw==')"), "atob('YWVybw==')")
  assert.equal(decodeRefsPlain('plain'), 'plain')
})

test('#5657 radius decodeRefsPlain 已遷兩支守門走共用出口、本地定義不再存在', () => {
  const names = ['token-radius-aero-2105', 'token-radius-choice-card-2105']
  assert.equal(new Set(names).size, names.length)
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => splitLines(fs.readFileSync(path.join(here, file), 'utf8')).some(line => /^import \{[^}]*\bdecodeRefsPlain\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 decodeRefsPlain 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeRefsPlain\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 decodeRefsPlain')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeRefsPlain'), name + ' 匯入清單要有裸名 decodeRefsPlain、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bdecodeRefsPlain\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    assert.ok(maskedLines.some(line => line.startsWith('const BANNED_NAMES =')), name + ' BANNED_NAMES 要是真宣告、不是註解或字串裡的同形行')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES =')), banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodeRefs') && banned.includes('decodeRefsPlain'), name + ' 的 BANNED_NAMES 那行要釘住 decodeRefs 與 decodeRefsPlain')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('decodeRefsPlain'), name + ' 不得在匯入行之外綁定 decodeRefsPlain')
    assert.ok(!bound.has('decodeRefs'), name + ' 不得再綁定本地 decodeRefs')
    const used = lines.filter(line => line !== importLine && line !== bannedLine).join('\n')
    assert.ok(/\bdecodeRefsPlain\s*\(/.test(lexJs(used).masked), name + ' 要實際呼叫裸名 decodeRefsPlain、不是只匯入不用')
  }
})

test('#5657 CRLF 與 unicode 行分隔：守門檔切行不留殘字、匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\u2028b\u2029c\rd'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
