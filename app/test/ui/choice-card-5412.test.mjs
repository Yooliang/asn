import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnChoiceCard, AsnChoiceGroup } from '../../ui/parts/choice-card.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('#5412 AsnChoiceCard 選取款：radio 與 aria-checked、圖示名、一般短標示，點了發 click', async () => {
  const m = mountComponent(AsnChoiceCard, { label: 'Claude', icon: 'claude', tag: '無終端畫面', selected: true })
  try {
    const card = m.find('.asn-choice-card')
    assert.ok(card, '有卡片')
    assert.equal(card.getAttribute('role'), 'radio')
    assert.equal(card.getAttribute('aria-checked'), 'true')
    assert.ok(card.classList.contains('on') && !card.classList.contains('off'))
    assert.equal(card.disabled, false)
    assert.equal(m.find('.asn-choice-ic').getAttribute('data-icon'), 'claude')
    assert.equal(m.find('.asn-choice-lb').textContent, 'Claude')
    const tag = m.find('.asn-choice-tag')
    assert.equal(tag.textContent, '無終端畫面')
    assert.ok(!tag.classList.contains('is-out'))
    await m.trigger(card, 'click')
    assert.equal(m.emitted('click').length, 1)
  } finally { m.unmount() }
})

test('#5412 AsnChoiceCard 停用款：off、disabled、強調短標示；沒圖示沒標示就不畫', () => {
  const m = mountComponent(AsnChoiceCard, { label: 'Gemini', tag: '尚未登入', tagEmphasis: true, disabled: true })
  try {
    const card = m.find('.asn-choice-card')
    assert.equal(card.getAttribute('aria-checked'), 'false')
    assert.ok(card.classList.contains('off') && !card.classList.contains('on'))
    assert.equal(card.disabled, true)
    assert.ok(m.find('.asn-choice-tag').classList.contains('is-out'))
    assertNoEl(m, '.asn-choice-ic')
  } finally { m.unmount() }
  const bare = mountComponent(AsnChoiceCard, { label: 'Codex' })
  try {
    assertNoEl(bare, '.asn-choice-tag')
    assert.equal(bare.find('.asn-choice-lb').textContent, 'Codex')
  } finally { bare.unmount() }
})

test('#5412 AsnChoiceGroup：radiogroup 與標籤，插槽照放', () => {
  const m = mountComponent(AsnChoiceGroup, { label: '模型' }, { slots: { default: () => '卡片區' } })
  try {
    const group = m.find('.asn-choice-group')
    assert.equal(group.getAttribute('role'), 'radiogroup')
    assert.equal(group.getAttribute('aria-label'), '模型')
    assert.ok(group.textContent.includes('卡片區'))
  } finally { m.unmount() }
})

test('#5412 守門：樣式只在 choice-card.css 一份，舊 pmodel 規則全刪，開夥伴對話框改用共用件', () => {
  const css = read('parts/choice-card.css')
  assert.match(css, /\.asn-choice-card\.on\{font-weight:600;border-color:var\(--accent\);background:#e6f1fc\}/)
  assert.match(css, /\.asn-choice-card\.off\{opacity:\.45;cursor:default\}/)
  assert.match(css, /\.asn-choice-tag\{margin-left:auto;/)
  for (const sheet of [read('themes/base/style.css'), read('themes/base/shared-look.css')]) {
    assert.ok(!/pmodel|partner-models/.test(sheet), '舊規則已刪')
  }
  const html = read('pages/list/list.html'), js = read('pages/list/list.js')
  assert.ok(html.includes('href="../../parts/choice-card.css"'), '清單頁載入共用件樣式')
  assert.ok(html.includes('<asn-choice-group label="模型">'), '廠牌卡外層用共用群組')
  assert.ok(js.includes("app.component('asn-choice-card', AsnChoiceCard)"), '清單頁有註冊卡片')
  assert.ok(js.includes("app.component('asn-choice-group', AsnChoiceGroup)"), '清單頁有註冊群組')
})
