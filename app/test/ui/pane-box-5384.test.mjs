import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnPaneBox } from '../../ui/parts/pane-box.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const slots = text => ({ default: () => text })

test('#5384 AsnPaneBox 問題款：插槽內容、標題、class，沒給標籤就不當群組', () => {
  const m = mountComponent(AsnPaneBox, { tone: 'ask', title: '要執行這個指令嗎？' }, { slots: slots('內容一') })
  try {
    const root = m.find('.asn-pane-box')
    assert.ok(root, '有外框')
    assert.ok(root.classList.contains('asn-pane-box--ask') && !root.classList.contains('asn-pane-box--confirm'))
    assert.equal(root.getAttribute('role'), null)
    assert.equal(root.getAttribute('aria-label'), null)
    assert.equal(m.find('.asn-pane-box-title').textContent, '要執行這個指令嗎？')
    assert.ok(root.textContent.includes('內容一'))
  } finally { m.unmount() }
})

test('#5384 AsnPaneBox 確認款：標籤變成群組的 aria-label，沒標題就不畫標題', () => {
  const m = mountComponent(AsnPaneBox, { tone: 'confirm', label: '確認送字' }, { slots: slots('內容二') })
  try {
    const root = m.find('.asn-pane-box')
    assert.ok(root.classList.contains('asn-pane-box--confirm') && !root.classList.contains('asn-pane-box--ask'))
    assert.equal(root.getAttribute('role'), 'group')
    assert.equal(root.getAttribute('aria-label'), '確認送字')
    assertNoEl(m, '.asn-pane-box-title')
    assert.ok(root.textContent.includes('內容二'))
  } finally { m.unmount() }
})

test('#5384 外框的樣式只有一份：結構在設定樣式檔、顏色在共用外觀檔，舊的自刻 class 規則都沒了', () => {
  const css = read('parts/style-settings.css'), look = read('themes/base/shared-look.css')
  assert.match(css, /\.asn-pane-box--confirm \.term-prompt-text\{max-height:clamp\(48px,calc\(100vh - 460px\),140px\)\}/)
  assert.match(look, /\.asn-pane-box--ask\{background:rgba\(255,255,255,\.4\)\}/)
  assert.match(look, /\.asn-pane-box--confirm\{background:rgba\(255,248,220,\.6\)\}/)
  for (const sheet of [css, look, read('themes/base/style.css')]) assert.ok(!/\.tp-ask|\.tp-confirm/.test(sheet), '舊規則已刪')
})

test('#5384 守門：終端窗格的提問與確認外框走共用容器，不再手刻', () => {
  const dialogs = read('parts/term-dialogs.mjs'), html = read('pages/list/list.html'), js = read('pages/list/list.js')
  assert.ok(!/class="tp-ask"|tp-ask-title/.test(dialogs), 'term-dialogs.mjs 不得再有 tp-ask 外框')
  assert.ok(!/class="tp-confirm"/.test(html), 'list.html 不得再有 tp-confirm 外框')
  assert.ok(!/pmodel/.test(dialogs), 'term-dialogs.mjs 不得再用 pmodel')
  assert.ok(dialogs.includes('<asn-pane-box tone="ask"'), '提問外框用共用容器')
  assert.ok(html.includes('<asn-pane-box tone="confirm" label="確認送字" v-if="termSendConfirmView">'), '確認外框用共用容器')
  assert.ok(js.includes("app.component('asn-pane-box', AsnPaneBox)"), '清單頁有註冊')
})

test('#5412 守門：選項卡只剩開夥伴對話框的廠牌卡，舊的 pmodel 規則與寫法都沒了', () => {
  const html = read('pages/list/list.html')
  const lines = html.split('\n').filter(l => /<asn-choice-card\b/.test(l))
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('@click="pickPartnerModel(m)"') && html.includes('<template v-for="m in dlgVendors" :key="m.id">'))
  assert.ok(!/pmodel/.test(html))
  for (const f of ['themes/base/style.css', 'themes/base/shared-look.css', 'parts/choice-card.css']) {
    const css = read(f)
    assert.equal(/pmodel|partner-models/.test(css), false, f)
  }
})
