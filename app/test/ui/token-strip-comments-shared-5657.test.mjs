import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, lexJs, stripCodeComments, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

test('#5657 stripJsComments 共用出口：註解換成等長空白、字串內的假註解不動', () => {
  assert.equal(stripJsComments('a=1 // hi\nb=/*x*/2'), 'a=1      \nb=     2')
  assert.equal(stripJsComments('s="//not" /*c*/'), 's="//not"      ')
  assert.equal(stripJsComments('a=1'), 'a=1')
})

test('#5657 stripHtmlComments／stripCodeComments 共用出口：HTML 註解拿掉、依開頭分派', () => {
  assert.equal(stripHtmlComments('<p><!--x-->hi</p>'), '<p> hi</p>')
  assert.equal(stripCodeComments('<p><!--x-->hi</p>', s => s), '<p> hi</p>')
  assert.equal(stripCodeComments('a=1//x'), 'a=1   ')
})

const checkMigrated = (sym, names, count) => {
  assert.equal(names.length, count, sym + ' 已遷清單支數要與標題一致')
  assert.equal(new Set(names).size, count, sym + ' 已遷清單不得重複登記')
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = source.split('\n')
    const importLine = lines.find(line => new RegExp(`^import \\{[^}]*\\b${sym}\\b[^}]*\\} from '\\.\\./helpers/js-import-guard-2105\\.mjs'$`).test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 ' + sym)
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes(`'${sym}'`), name + ' 的 BANNED_NAMES 那行要釘住 ' + sym)
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has(sym), name + ' 不得在匯入行之外綁定 ' + sym)
  }
}

test('#5657 stripCodeComments 已遷二十五支守門走共用出口、本地定義不再存在', () => {
  checkMigrated('stripCodeComments', ['token-radius-about-panel-2105', 'token-radius-launch-stage-2105', 'token-radius-modern-2105', 'token-radius-voice-screen-2105', 'token-spacing-about-panel-2105', 'token-spacing-account-card-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-chat-media-2105', 'token-spacing-choice-card-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-line-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-open-wait-2105', 'token-spacing-parts-2105', 'token-spacing-relogin-drawer-2105', 'token-spacing-shared-look-2105', 'token-spacing-skin-common-2105', 'token-spacing-style-base-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105'], 25)
})

test('#5657 stripHtmlComments 已遷十八支守門走共用出口、本地定義不再存在', () => {
  checkMigrated('stripHtmlComments', ['token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-spacing-about-panel-2105', 'token-spacing-aero-2105', 'token-spacing-ask-box-2105', 'token-spacing-choice-card-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-mobile-css-2105', 'token-spacing-mobile-page-2105', 'token-spacing-modern-2105', 'token-spacing-parts-2105', 'token-spacing-shared-look-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105'], 18)
})

test('#5657 stripJsComments 已遷十二支守門走共用出口、本地定義不再存在', () => {
  checkMigrated('stripJsComments', ['token-radius-site-official-sub-2105', 'token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-spacing-ask-box-2105', 'token-spacing-group-2105', 'token-spacing-launch-stage-2105', 'token-spacing-mobile-css-2105', 'token-spacing-mobile-page-2105', 'token-spacing-modern-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-voice-screen-2105'], 12)
})
