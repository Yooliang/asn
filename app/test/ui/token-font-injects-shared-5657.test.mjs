import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fontInjects } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const LOCAL_OK = ['token-font-aero-2105', 'token-font-mobile-page-2105', 'token-font-skin-common-2105', 'token-font-voice-screen-2105']
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 fontInjects 共用出口：JS 注入重定義字級／間距 token 或 font-size 都抓得到', () => {
  for (const bad of ["el.style.setProperty('--fs-3', '99px')", "el.style.setProperty('--sp-2', '8px')", "el.style.setProperty('font-size', '99px')", "el.style.setProperty('--fs' + '-3', '99px')", "CSS.registerProperty({name:'--fs-3',syntax:'<length>',inherits:false})", 'el.style.fontSize = "99px"', "sheet.insertRule(':root{--fs-3:99px}')", "sheet.insertRule('.a{font-size:99px}')", "el.style.cssText = '--sp-2:8px'", "el.style.cssText = 'font-size:99px'"]) assert.equal(fontInjects(bad), true, bad)
  assert.equal(fontInjects("el.style.setProperty('&#45;&#45;fs-3', '99px')"), true, 'HTML entity 編碼的 token 名也要抓到')
  assert.equal(fontInjects(String.raw`el.style.setProperty('--fs\-3', '99px')`), true, 'CSS 跳脫的 token 名也要抓到')
  for (const ok of ["el.style.setProperty('--brand', '99px')", "el.style.setProperty('--fs-9', '99px')", "el.style.setProperty('--fs-33', '99px')", "CSS.registerProperty({name:'--brand',syntax:'<length>',inherits:false})", "el.style.color = 'red'", "sheet.insertRule('.a{color:red}')", "el.style.cssText = 'color:red'", ':root{--fs-3:99px}']) assert.equal(fontInjects(ok), false, ok)
})

test('#5657 fontInjects 已遷守門走共用出口、本地 injects 定義不再存在', () => {
  const users = [...tokenGuards()].filter(([, source]) => splitLines(source).some(line => /^import \{[^}]*\bfontInjects\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))).map(([name]) => name)
  const migrated = [...new Set([...guardsImporting('fontInjects', 'token-font-page-2105'), ...users])].sort()
  assert.ok(migrated.length >= 1, `掃到 ${migrated.length} 支守門走共用 fontInjects，不該少於 1 支`)
  assert.deepEqual(strayLocals('fontInjects'), [], '守門不得再有本地 fontInjects')
  assert.deepEqual(strayLocals('injects', LOCAL_OK), [], '沒走共用 fontInjects、也不在 LOCAL_OK 裡：改回本地 injects，或新守門沒接共用出口')
  for (const name of migrated) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bfontInjects\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 fontInjects')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('fontInjects'), name + ' 匯入清單要有裸名 fontInjects、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('fontInjects'), name + ' 的 BANNED_NAMES 那行要釘住 fontInjects')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('fontInjects'), name + ' 不得在匯入行之外綁定 fontInjects')
    assert.ok(!bound.has('injects'), name + ' 不得再有本地 injects 綁定')
    assert.ok(/(?<![\w$.])fontInjects\s*\(/.test(lexJs(rest).masked), name + ' 要實際呼叫共用 fontInjects')
  }
})
