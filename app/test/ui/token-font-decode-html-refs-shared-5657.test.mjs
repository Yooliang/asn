import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeHtmlRefs } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

test('#5657 decodeHtmlRefs 共用出口：與四支守門原本地定義等價的解碼行為', () => {
  assert.equal(decodeHtmlRefs('--fs&hyphen;3&colon;99px'), '--fs-3:99px')
  assert.equal(decodeHtmlRefs('--fs&#45;3&#58;99px'), '--fs-3:99px')
  assert.equal(decodeHtmlRefs('--fs&#x2d;3'), '--fs-3')
  assert.equal(decodeHtmlRefs('--fs&bsol;2d 3'), '--fs\\2d 3')
  assert.equal(decodeHtmlRefs('aero%2ecss'), 'aero.css')
  assert.equal(decodeHtmlRefs('&sol;'), '/')
  assert.equal(decodeHtmlRefs('&amp'), '&')
  assert.equal(decodeHtmlRefs('&#0;'), '\uFFFD')
})

test('#5657 已遷十五支 font 守門走共用 decodeHtmlRefs、本地定義不再存在', () => {
  const names = ['token-font-aero-2105', 'token-font-chat-media-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-line-2105', 'token-font-style-base-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105', 'token-font-account-card-2105', 'token-font-launch-stage-2105', 'token-font-modern-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105']
  assert.equal(names.length, 15)
  assert.equal(new Set(names).size, names.length)
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = source.split(/\r?\n/)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeHtmlRefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 decodeHtmlRefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeHtmlRefs'), name + ' 匯入清單要有裸名 decodeHtmlRefs、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'decodeHtmlRefs'"), name + ' 的 BANNED_NAMES 那行要釘住 decodeHtmlRefs')
    assert.ok(bannedLine && bannedLine.includes("'ASCII_ENTITIES'"), name + ' 的 BANNED_NAMES 那行要釘住 ASCII_ENTITIES')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodeHtmlRefs'), name + ' 不得在匯入行之外綁定 decodeHtmlRefs')
    assert.ok(!boundNames(lexJs(rest).tokens).has('ASCII_ENTITIES'), name + ' 不得在匯入行之外綁定 ASCII_ENTITIES')
  }
})
