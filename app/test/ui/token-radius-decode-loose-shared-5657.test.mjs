import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeLooseEntities } from '../helpers/token-radius-scan-2105.mjs'
import { bannedNamesOf, boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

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

test('#5657 decodeLooseEntities 已遷十三支守門走共用出口、本地定義不再存在', () => {
  const names = ['token-radius-aero-2105', 'token-radius-choice-card-2105', 'token-radius-line-2105', 'token-radius-about-panel-2105', 'token-radius-launch-stage-2105', 'token-radius-voice-screen-2105', 'token-radius-mobile-css-2105', 'token-radius-kit-2105', 'token-radius-modern-2105', 'token-radius-relogin-drawer-2105', 'token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-radius-style-shell-2105']
  assert.equal(names.length, 13)
  assert.equal(new Set(names).size, names.length)
  const importers = fs.readdirSync(here).filter(file => /^token-.*-2105\.test\.mjs$/.test(file)).filter(file => splitLines(fs.readFileSync(path.join(here, file), 'utf8')).some(line => /^import \{[^}]*\bdecodeLooseEntities\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(importers, [...names].sort(), '登記名單要全覆蓋目錄裡真匯入 decodeLooseEntities 的守門、漏登或誤登都紅')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeLooseEntities\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 decodeLooseEntities')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeLooseEntities'), name + ' 匯入清單要有裸名 decodeLooseEntities、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bdecodeLooseEntities\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    assert.ok(maskedLines.some(line => line.startsWith('const BANNED_NAMES =')), name + ' BANNED_NAMES 要是真宣告、不是註解或字串裡的同形行')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES =')), banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodeLooseEntities') && banned.includes('LOOSE_ENTITIES'), name + ' 的 BANNED_NAMES 那行要釘住 decodeLooseEntities 與 LOOSE_ENTITIES')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('decodeLooseEntities'), name + ' 不得在匯入行之外綁定 decodeLooseEntities')
    assert.ok(!bound.has('LOOSE_ENTITIES'), name + ' 不得再綁定 LOOSE_ENTITIES')
    const used = lines.filter(line => line !== importLine && line !== bannedLine).join('\n')
    assert.ok(/\bdecodeLooseEntities\b/.test(lexJs(used).masked), name + ' 要實際引用裸名 decodeLooseEntities、不是只匯入不用')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
