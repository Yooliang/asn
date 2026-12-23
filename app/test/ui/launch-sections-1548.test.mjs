// #1548 ①：啟動設定頁分成四區，說明文字只留使用者能動手的話（純畫面）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LAUNCH_MAX_NOTE } from '../../ui/lib/launch/launch-prefs.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const rd = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const panel = rd('ui/lib/settings/settings-panel.mjs')
const launch = panel.slice(panel.indexOf('<template #tools="{ vendor }">'), panel.indexOf('<template #claude>'))
const pos = s => { const i = launch.indexOf(s); assert.ok(i > 0, `進階設定各家的工具那一段找不到：${s}`); return i }
const security = panel.slice(panel.indexOf('<div v-if="cat === SECURITY_KEY"'), panel.indexOf(`<div v-if="catKey === 'window'"`))
const secPos = s => { const i = security.indexOf(s); assert.ok(i > 0, `安全性頁找不到：${s}`); return i }

test('#1548 工具清單在進階設定各家（#5998 第三片）；安全限制（#5998）整區搬到安全性頁的「開新夥伴」（#3821 拿掉最下面的進階）', () => {
  pos('<h3 class="sec-h">{{ ADVANCED_TEXT.toolHead }}</h3>')
  assert.equal(panel.includes("catKey === 'launch'"), false, '啟動設定整類拿掉')
  assert.equal(launch.includes('安全限制'), false, '工具那一段沒有安全限制')
  assert.ok(secPos(':title="SECURITY_TEXT.launchHead"') < secPos('可以開新夥伴的資料夾'), '資料夾清單在安全性頁的開新夥伴那一段')
})

test('#1548 各欄位歸對區：CLI 清單在進階設定各家、白名單與上限在安全性頁（#5998）、最下面不再有「進階」（#3821）；Claude 外掛與 pi 互通在「進階設定」那一家', () => {
  pos('class="launch-tools"')
  for (const gone of ['aria-label="Claude 外掛"', 'aria-label="pi 與 ASN 互通"', '外掛與互通', '可以開新夥伴的資料夾', 'id="set-note-launch-max"']) assert.equal(launch.includes(gone), false, gone)
  const slot = name => { const from = panel.indexOf(`<template #${name}>`); return panel.slice(from, Math.min(...['<template #claude>', '<template #pi>', '</asn-advanced-settings>'].map(t => panel.indexOf(t, from + 1)).filter(i => i > 0))) }
  assert.ok(slot('claude').includes('aria-label="Claude 外掛"'), 'Claude 外掛在 Claude 頁')
  assert.ok(slot('pi').includes('aria-label="pi 與 ASN 互通"'), 'pi 互通在 pi 頁')
  const head = secPos(':title="SECURITY_TEXT.launchHead"')
  assert.ok(secPos('可以開新夥伴的資料夾') > head && secPos('id="set-note-launch-max"') > head)
  for (const gone of ['<summary>進階', 'class="set-adv"', '密碼小幫手']) assert.equal(launch.includes(gone), false, gone)
})

test('#1548 清單樣式：名稱與版本分欄（launch-tools 有 css、名稱欄有固定寬度），窄版按鈕靠右', () => {
  const css = styleCss()
  assert.match(css, /\.launch-tools li\{display:flex/)
  assert.match(css, /\.launch-tools \.launch-name\{[^}]*width:\d+px/)
  assert.match(css, /\.launch-set \.upd-row\{[^}]*justify-content:flex-end/)
  assert.match(css, /\.launch-set \.set-card>\.asn-btn\{[^}]*align-self:flex-end/)
})

test('#1548 說明文字只寫使用者能動手的話：不出現解釋系統的字眼、每小時上限說明是一句', () => {
  const texts = [launch.replace(/<[^>]+>/g, ' ').replace(/\{\{[^}]*\}\}/g, ' '), security.replace(/<[^>]+>/g, ' ').replace(/\{\{[^}]*\}\}/g, ' '), LAUNCH_MAX_NOTE].join('\n')
  for (const w of ['偵測', 'launcher.json', '自動產生', '不上傳雲端', '新裝時預設']) assert.ok(!texts.includes(w), `不該出現「${w}」`)
  assert.equal(LAUNCH_MAX_NOTE, '自己在這台電腦上開不受限制；超過時對方會看到提示，下一個小時就能再開。')
  assert.ok(LAUNCH_MAX_NOTE.includes('自己在這台電腦上開不受限制'), '要寫明自己開不受限')
  assert.match(security, /別的設備一小時最多替這台開/, "欄位文字寫明只限制別的設備")
  assert.doesNotMatch(launch, /class="launch-note"/)
})

test('#3980 窄版「有新版」不被擠成直排：整段不拆字、放不下整段換行，工具名版本登入也不拆', () => {
  const css = styleCss()
  const rule = sel => {
    const m = [...css.matchAll(new RegExp(`\\.launch-tools \\.${sel}\\{([^}]*)\\}`, 'g'))]
    assert.ok(m.length, `找不到 .launch-tools .${sel}`)
    return m.map(x => x[1]).join(';')
  }
  const latest = rule('launch-latest')
  assert.match(latest, /white-space:nowrap/, '有新版整段不拆字')
  assert.match(latest, /min-width:max-content/, '放不下時整段換行，不被壓成一字寬')
  assert.doesNotMatch(latest, /min-width:0/, '不能再允許壓到比文字窄')
  for (const sel of ['launch-name', 'launch-ver', 'launch-login']) {
    assert.match(rule(sel), /white-space:nowrap/, `${sel} 不拆字`)
  }
  assert.match(css, /\.launch-tools li\{[^}]*flex-wrap:wrap/, '一列放不下要換行')
})
