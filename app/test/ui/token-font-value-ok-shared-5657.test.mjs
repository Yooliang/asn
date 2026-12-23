import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeFontValueOk, makeFontValueOkAnyPxFallback } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 makeFontValueOk 共用工廠：核心只准 var(--fs-1..4) 與尺度備援，額外白名單逐檔傳入', () => {
  const core = makeFontValueOk()
  for (const good of ['var(--fs-1)', 'VAR( --fs-4 )', 'var(--fs-2,12px)', 'var(--fs-3, var(--fs-2, 12px))']) assert.equal(core({ value: good }), true, good)
  for (const bad of ['14px', 'inherit', 'var(--fs-5)', 'var(--fs-2,13px)', 'var(--fs-2,var(--fs-5))', 'calc(var(--fs-2) * 2)', '1rem']) assert.equal(core({ value: bad }), false, bad)
  const withExtra = makeFontValueOk([/^inherit$/i])
  assert.equal(withExtra({ value: 'INHERIT' }), true)
  assert.equal(withExtra({ value: 'initial' }), false)
})

test('#5657 makeFontValueOk 已遷十八支 font 守門走共用工廠、本地判定不再存在', () => {
  for (const name of ['token-font-aero-2105', 'token-font-mobile-page-2105', 'token-font-launch-stage-2105', 'token-font-modern-2105', 'token-font-account-card-2105', 'token-font-ask-box-2105', 'token-font-chat-media-2105', 'token-font-parts-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-style-base-2105', 'token-font-style-settings-2105', 'token-font-style-shell-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeFontValueOk\b[^}]*\} from '\.\.\/helpers\/token-font-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-scan 匯入 makeFontValueOk')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeFontValueOk'), name + ' 匯入清單要有裸名 makeFontValueOk、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeFontValueOk'"), name + ' 的 BANNED_NAMES 那行要釘住 makeFontValueOk')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeFontValueOk'), name + ' 不得在匯入行之外綁定 makeFontValueOk')
    const factoryLines = lines.filter(line => /^const fontValueOk = makeFontValueOk\((?:\[.*\])?\)$/.test(line))
    assert.equal(factoryLines.length, 1, name + ' 要恰有一行工廠定義 const fontValueOk = makeFontValueOk(...)')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^const fontValueOk = makeFontValueOk\((?:\[.*\])?\)$/.test(line)), name + ' 工廠行在遮罩後仍要是程式碼、不准藏在字串或註解裡')
    const restWithoutFactory = lines.filter(line => line !== importLine && line !== factoryLines[0]).join('\n')
    assert.ok(!boundNames(lexJs(restWithoutFactory).tokens).has('fontValueOk'), name + ' 不得在工廠行之外綁定 fontValueOk')
  }
})

test('#5657 makeFontValueOkAnyPxFallback 寬版工廠：備援任意 px、其餘不放寬，已遷兩支走寬版', () => {
  const wide = makeFontValueOkAnyPxFallback()
  for (const good of ['var(--fs-1)', 'var(--fs-2,13px)', 'var(--fs-2,.5px)', 'var(--fs-3, var(--fs-2, 99px))']) assert.equal(wide({ value: good }), true, good)
  for (const bad of ['14px', 'inherit', 'var(--fs-5)', 'var(--fs-2,1rem)', 'var(--fs-2,-12px)', 'var(--fs-2,var(--fs-5))', 'calc(var(--fs-2) * 2)']) assert.equal(wide({ value: bad }), false, bad)
  const expectedFactory = {
    'token-font-about-panel-2105': String.raw`const fontValueOk = makeFontValueOkAnyPxFallback([/^(?:inherit|initial|unset|revert|revert-layer)$/i])`,
    'token-font-choice-card-2105': String.raw`const fontValueOk = makeFontValueOkAnyPxFallback([/^(?:inherit|initial|unset|revert|revert-layer)$/i, /^(?:12px|11px)$/])`,
  }
  for (const name of ['token-font-about-panel-2105', 'token-font-choice-card-2105']) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeFontValueOkAnyPxFallback\b[^}]*\} from '\.\.\/helpers\/token-font-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-scan 匯入 makeFontValueOkAnyPxFallback')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeFontValueOkAnyPxFallback'), name + ' 匯入清單要有裸名 makeFontValueOkAnyPxFallback、不准別名頂替')
    const bannedLine = lines.find(line => line.startsWith('const BANNED_NAMES ='))
    assert.ok(bannedLine && bannedLine.includes("'makeFontValueOkAnyPxFallback'"), name + ' 的 BANNED_NAMES 那行要釘住 makeFontValueOkAnyPxFallback')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('makeFontValueOkAnyPxFallback'), name + ' 不得在匯入行之外綁定 makeFontValueOkAnyPxFallback')
    const factoryLines = lines.filter(line => /^const fontValueOk = makeFontValueOkAnyPxFallback\((?:\[.*\])?\)$/.test(line))
    assert.equal(factoryLines.length, 1, name + ' 要恰有一行工廠定義 const fontValueOk = makeFontValueOkAnyPxFallback(...)')
    assert.equal(factoryLines[0], expectedFactory[name], name + ' 工廠行與 extra 參數要逐字釘住、不准改寬')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^const fontValueOk = makeFontValueOkAnyPxFallback\((?:\[.*\])?\)$/.test(line)), name + ' 工廠行在遮罩後仍要是程式碼、不准藏在字串或註解裡')
    const restWithoutFactory = lines.filter(line => line !== importLine && line !== factoryLines[0]).join('\n')
    assert.ok(!boundNames(lexJs(restWithoutFactory).tokens).has('fontValueOk'), name + ' 不得在工廠行之外綁定 fontValueOk')
    assert.ok(!source.includes('const fontValueOk = d =>'), name + ' 本地 fontValueOk 判定要拿掉')
  }
})
