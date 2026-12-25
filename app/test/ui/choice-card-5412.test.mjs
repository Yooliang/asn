import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnChoiceCard, AsnChoiceGroup } from '../../ui/parts/choice-card.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('#5412 AsnChoiceCard 一般卡：名稱、圖示名稱帶成 data-icon、沒選沒停用、沒短標示就不畫', () => {
  const m = mountComponent(AsnChoiceCard, { label: 'Claude', icon: 'claude' })
  try {
    const b = m.find('button.asn-choice')
    assert.equal(b.getAttribute('type'), 'button')
    assert.equal(b.getAttribute('role'), 'radio')
    assert.equal(b.getAttribute('aria-checked'), 'false')
    assert.equal(b.disabled, false)
    assert.ok(!b.classList.contains('on') && !b.classList.contains('off'))
    assert.equal(m.find('.asn-choice-lb').textContent, 'Claude')
    assert.equal(m.find('.asn-choice-ic').getAttribute('data-icon'), 'claude')
    assertNoEl(m, '.asn-choice-tag')
  } finally { m.unmount() }
})

test('#5412 AsnChoiceCard 選取：on、aria-checked=true', () => {
  const m = mountComponent(AsnChoiceCard, { label: 'Codex', icon: 'codex', selected: true })
  try {
    const b = m.find('.asn-choice')
    assert.ok(b.classList.contains('on'))
    assert.equal(b.getAttribute('aria-checked'), 'true')
  } finally { m.unmount() }
})

test('#5412 AsnChoiceCard 停用：off 且按鈕真的 disabled，點了不送 click；短標示一般色', () => {
  let clicks = 0
  const m = mountComponent(AsnChoiceCard, { label: 'Grok', icon: 'grok', disabled: true, tag: '尚未安裝', onClick: () => { clicks++ } })
  try {
    const b = m.find('.asn-choice')
    assert.ok(b.classList.contains('off'))
    assert.equal(b.disabled, true)
    const tag = m.find('.asn-choice-tag')
    assert.equal(tag.textContent, '尚未安裝')
    assert.ok(!tag.classList.contains('is-accent'))
    b.click()
    assert.equal(clicks, 0)
  } finally { m.unmount() }
})

test('#5412 AsnChoiceCard 強調短標示：is-accent；沒停用點了會送 click', () => {
  let clicks = 0
  const m = mountComponent(AsnChoiceCard, { label: 'Gemini', icon: 'gemini', tag: '尚未登入', tagAccent: true, onClick: () => { clicks++ } })
  try {
    assert.ok(m.find('.asn-choice-tag').classList.contains('is-accent'))
    assert.equal(m.find('.asn-choice').disabled, false)
    m.find('.asn-choice').click()
    assert.equal(clicks, 1)
  } finally { m.unmount() }
})

test('#5412 AsnChoiceCard 沒給圖示名稱就不帶 data-icon', () => {
  const m = mountComponent(AsnChoiceCard, { label: '自訂' })
  try { assert.equal(m.find('.asn-choice-ic').getAttribute('data-icon'), null) } finally { m.unmount() }
})

test('#5412 AsnChoiceGroup：radiogroup、aria-label、卡片放插槽', () => {
  const m = mountComponent(AsnChoiceGroup, { label: '模型' }, { slots: { default: () => '甲乙' } })
  try {
    const g = m.find('.asn-choice-group')
    assert.equal(g.getAttribute('role'), 'radiogroup')
    assert.equal(g.getAttribute('aria-label'), '模型')
    assert.ok(g.textContent.includes('甲乙'))
  } finally { m.unmount() }
})

test('#5412 樣式只有一份在共用元件檔：選取、停用、短標示、強調色都在，共用件不寫死廠牌', () => {
  const css = read('parts/choice-card.css'), js = read('parts/choice-card.mjs')
  for (const re of [/\.asn-choice\{border:1px solid var\(--line\);background:var\(--panel-soft\)/, /\.asn-choice\.on\{font-weight:600;border-color:var\(--accent\);background:#e6f1fc\}/, /\.asn-choice\.off\{opacity:\.55;cursor:default\}/, /\.asn-choice-tag\.is-accent\{color:var\(--accent\)\}/]) assert.match(css, re)
  assert.ok(!/claude|codex|gemini|grok/i.test(css + js))
})

test('#5412 清單頁：開夥伴對話框的廠牌卡走共用元件並註冊、載入樣式', () => {
  const html = read('pages/list/list.html'), js = read('pages/list/list.js')
  assert.ok(html.includes('<asn-choice-group label="模型">'))
  assert.ok(html.includes(':tag-accent="m.badge.kind === \'loggedOut\'"'))
  assert.ok(html.includes('href="../../parts/choice-card.css"'))
  assert.ok(js.includes("app.component('asn-choice-card', AsnChoiceCard)") && js.includes("app.component('asn-choice-group', AsnChoiceGroup)"))
})
