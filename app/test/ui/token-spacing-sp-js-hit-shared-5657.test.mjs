import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spJsHit } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const LOCAL_OK = ['token-spacing-about-panel-2105', 'token-spacing-ask-box-2105', 'token-spacing-choice-card-2105', 'token-spacing-group-2105', 'token-spacing-kit-2105', 'token-spacing-launch-stage-2105', 'token-spacing-mobile-css-2105', 'token-spacing-modern-2105', 'token-spacing-style-settings-2105', 'token-spacing-style-shell-2105', 'token-spacing-update-panel-2105', 'token-spacing-voice-screen-2105']
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 spacing spJsHit 共用出口：與七支守門原本地定義逐字等價的判定', () => {
  assert.equal(spJsHit("el.style.setProperty('--sp-2','9px')"), true)
  assert.equal(spJsHit("el.style.setProperty('--sp'+'-2','9px')"), true)
  assert.equal(spJsHit("CSS.registerProperty({name:'--sp-2'})"), true)
  assert.equal(spJsHit("el.style.cssText='--sp-2:9px'"), true)
  assert.equal(spJsHit("el.style.setProperty('--sp-22','9px')"), false)
  assert.equal(spJsHit("el.style.setProperty('--brand','var(--sp-2)')"), false)
  assert.equal(spJsHit("CSS.registerProperty({rename:'--sp-2'})"), false)
  assert.equal(spJsHit("// el.style.setProperty('--sp-2','9px') 說明"), false)
})

test('#5657 已遷 spacing 守門走共用 spJsHit、本地定義不再存在', () => {
  const names = guardsImporting('spJsHit', 'token-spacing-relogin-drawer-scan-2105')
  assert.ok(names.length >= 7, `掃到 ${names.length} 支守門走共用 spJsHit，不該少於 7 支`)
  assert.deepEqual(strayLocals('spJsHit', LOCAL_OK), [], '沒走共用 spJsHit、也不在 LOCAL_OK 裡：改回本地定義，或新守門沒接共用出口')
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line) && line.slice(line.indexOf('{') + 1, line.indexOf('}')).split(',').map(part => part.trim()).includes('spJsHit'))
    assert.ok(importLine, name + ' 要有一行真匯入以裸名從 spacing scan helper 匯入 spJsHit')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('spJsHit'), name + ' 的 BANNED_NAMES 那行要釘住 spJsHit')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('spJsHit'), name + ' 不得在匯入行之外綁定 spJsHit')
  }
})
