import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settings = read('parts/style-settings.css'), parts = read('parts/parts.css'), base = read('themes/base/mobile.css')
const ruleOf = (css, sel) => {
  const at = css.split('\n').filter(l => l.startsWith(`${sel}{`))
  assert.equal(at.length, 1, `要剛好一條 ${sel}`)
  return at[0].slice(sel.length + 1, -1)
}

test('#7158 協作頁找人那一格吃剩下的寬度，張數那幾格照舊 72px', () => {
  assert.match(ruleOf(settings, '.launch-set label.launch-max .set-input'), /flex:none;width:72px/)
  const find = ruleOf(settings, '.launch-set label.launch-max .set-input[type="search"]')
  assert.match(find, /flex:1 1 /)
  assert.match(find, /width:auto/)
  assert.match(read('parts/collab-panel.mjs'), /<input class="set-input" type="search" :placeholder="T\.findPlaceholder"/)
})

test('#7158 補卡的卡種按鈕縮成內容寬，外框不撐滿整列', () => {
  assert.match(ruleOf(settings, '.collab-grant>.asn-segmented'), /align-self:flex-start/)
  assert.match(read('parts/collab-panel.mjs'), /class="set-card collab-grant"[^>]*>\s*<header[\s\S]*?<\/header>\s*<asn-segmented /)
})

test('#7158 通知設定折成兩行時，列與列的距離比標題到自己按鈕的距離大', () => {
  assert.match(ruleOf(settings, '.asn-sec:has(> .asn-row[data-topic])'), /container-type:inline-size/)
  const narrow = settings.split('\n').filter(l => l.startsWith('@container') && l.includes('.asn-row[data-topic] + .asn-row[data-topic]'))
  assert.equal(narrow.length, 1)
  const px = v => Number(new RegExp(`--${v}:\\s*(\\d+)px`).exec(read('themes/base/kit.css'))[1])
  const between = /margin-top:var\(--(sp-\d)\)/.exec(narrow[0])[1]
  assert.match(ruleOf(parts, '.asn-row'), /gap:var\(--asn-gap-s\)/)
  const inside = /--asn-gap-s:\s*(?:(\d+)px|var\(--(sp-\d)[,)])/.exec(parts)
  assert.ok(px(between) > (inside[1] ? Number(inside[1]) : px(inside[2])), '列距要大於標題與自己按鈕的距離')
})

test('#7158 「換帳號」跟其他段同一種版面：窄版也是標題靠左、開關靠右，不包會被置中的卡片', async () => {
  const { AsnOtherAccountAuto } = await import('../../ui/parts/other-account-auto.mjs')
  assert.match(base, /\.m-card:first-child\{align-items:center\}/, '前提：第一張卡會置中')
  const m = mountComponent(AsnOtherAccountAuto, { value: true, layout: 'stack' })
  try {
    assert.ok(m.find('.m-card') === null)
    assert.ok(m.find('section.asn-sec > h3.asn-sec-title.has-aside'), '標題列與範圍小字')
    assert.ok(m.find('section.asn-sec > .asn-row .asn-row-ctl button[role="switch"]'), '開關在列尾')
  } finally { m.unmount() }
})
