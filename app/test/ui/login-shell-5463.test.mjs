import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnLoginShell } from '../../ui/parts/login-shell.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('#5463 AsnLoginShell：手機外框、換頭像、標題與插槽內容', () => {
  const m = mountComponent(AsnLoginShell, { phone: true, heading: '歡迎使用 ASN', avatar: 'data:image/png;base64,AA==' }, { slots: { sky: () => '天空', default: () => '卡片內容' } })
  try {
    const pane = m.find('.login-pane')
    assert.ok(pane && pane.classList.contains('pane') && pane.classList.contains('login-phone'), '手機時掛 login-phone')
    assert.ok(pane.textContent.includes('天空'), '天空背景放 sky 插槽')
    const card = m.find('.login-card')
    assert.ok(card && card.textContent.includes('卡片內容'), '內容放預設插槽')
    const avatar = m.find('.login-avatar')
    assert.ok(avatar && !avatar.classList.contains('is-logo'), '有上次頭像就不掛 is-logo')
    assert.equal(avatar.querySelector('img').getAttribute('src'), 'data:image/png;base64,AA==')
    assert.equal(m.find('.login-h').textContent, '歡迎使用 ASN')
  } finally { m.unmount() }
})

test('#5463 AsnLoginShell：沒頭像用 logo、失敗卡不畫頭像、沒卡片時只剩外框', () => {
  const logo = mountComponent(AsnLoginShell, { heading: '標題' }, { slots: { default: () => '內容' } })
  try {
    assert.ok(!logo.find('.login-pane').classList.contains('login-phone'), '電腦版不掛 login-phone')
    const avatar = logo.find('.login-avatar')
    assert.ok(avatar.classList.contains('is-logo'), '沒頭像掛 is-logo')
    assert.equal(avatar.querySelector('img').getAttribute('src'), '../../img/logo.svg')
  } finally { logo.unmount() }
  const failed = mountComponent(AsnLoginShell, { heading: '標題', showAvatar: false }, { slots: { default: () => '失敗原因' } })
  try {
    assertNoEl(failed, '.login-avatar')
    assert.equal(failed.find('.login-h').textContent, '標題')
    assert.ok(failed.find('.login-card').textContent.includes('失敗原因'))
  } finally { failed.unmount() }
  const empty = mountComponent(AsnLoginShell, { heading: '標題', showCard: false }, { slots: { default: () => '不該出現' } })
  try {
    assert.ok(empty.find('.login-pane'), '沒卡片時外框還在')
    assertNoEl(empty, '.login-card')
  } finally { empty.unmount() }
})

test('#5463 守門：登入頁與引導頁的外框只剩元件一處，兩頁都註冊', () => {
  for (const [html, js] of [['pages/login/login.html', 'pages/login/login.js'], ['pages/onboard/onboard.html', 'pages/onboard/onboard.js']]) {
    const page = read(html)
    assert.ok(page.includes('<asn-login-shell'), `${html} 用共用外框`)
    assert.ok(!/class="[^"]*login-(pane|card|avatar|h)\b/.test(page), `${html} 不得再自刻登入外框`)
    assert.ok(read(js).includes("app.component('asn-login-shell', AsnLoginShell)"), `${js} 有註冊`)
  }
  assert.ok(read('pages/login/login.html').includes('<asn-login-shell :phone="isPhone" heading="歡迎使用 ASN" :avatar="lastAvatar">'), '登入頁 heading／phone／avatar 接線釘住')
  assert.ok(read('pages/onboard/onboard.html').includes('<asn-login-shell :phone="isPhone" :heading="TEXT.title" :show-card="steps.length > 0 || !!failed" :show-avatar="steps.length > 0">'), '引導頁 heading／phone／show-card／show-avatar 接線釘住')
  const shell = read('parts/login-shell.mjs')
  for (const cls of ['login-pane', 'login-card', 'login-avatar', 'login-h']) {
    assert.equal(shell.split(`class="`).filter(part => part.startsWith(cls) || part.includes(` ${cls}"`)).length, 1, `${cls} 只在元件出現一次`)
  }
})
