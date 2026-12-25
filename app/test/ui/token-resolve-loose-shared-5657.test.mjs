import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveLoose } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r?\n/)

test('#5657 resolveLoose 共用出口：相對／根相對／上層／編碼段解析與原本地版等價', () => {
  assert.equal(resolveLoose('ui/pages/a.html', 'kit.css'), 'ui/pages/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', '../themes/kit.css'), 'ui/themes/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', '/ui/kit.css'), 'ui/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', './kit.css?v=1#x'), 'ui/pages/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', '%2e%2e/kit.css'), 'ui/kit.css')
  assert.equal(resolveLoose('ui/pages/a.html', 'themes\\kit.css'), 'ui/pages/themes/kit.css')
})

test('#5657 resolveLoose 共用出口：外部 scheme 與 protocol-relative 不冒充本地路徑', () => {
  assert.equal(resolveLoose('ui/a.html', 'https://example.com/kit.css'), '\0https://example.com/kit.css')
  assert.equal(resolveLoose('ui/a.html', '//example.com/kit.css'), '\0//example.com/kit.css')
  assert.equal(resolveLoose('ui/a.html', '  javascript:x()'), '\0javascript:x()')
})

test('#5657 resolveLoose 已遷十二支 radius 守門走共用出口、本地定義不再存在', () => {
  for (const name of ['token-radius-about-panel-2105', 'token-radius-account-card-2105', 'token-radius-chat-media-2105', 'token-radius-group-2105', 'token-radius-line-2105', 'token-radius-mobile-css-2105', 'token-radius-mobile-page-2105', 'token-radius-parts-2105', 'token-radius-shared-look-2105', 'token-radius-skin-common-2105', 'token-radius-style-base-2105', 'token-radius-update-panel-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bresolveLoose\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 resolveLoose')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('resolveLoose'), name + ' 匯入清單要有裸名 resolveLoose、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('resolveLoose'), name + ' 的 BANNED_NAMES 那行要釘住 resolveLoose')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('resolveLoose'), name + ' 不得在匯入行之外綁定 resolveLoose')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
