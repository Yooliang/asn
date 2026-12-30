import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { AsnNoticePage } from '../../ui/parts/notice-page.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const AVATAR = 'data:image/png;base64,iVBORw0KGgo='

test('_5423_通知頁頁首走共用的手機頁首_帶使用者頭像與狀態外框_按頭像送出開設定的事件', () => {
  const m = mountComponent(AsnNoticePage, { meAv: AVATAR, me: { status: 'online' } })
  const head = m.find('header.m-head')
  assert.ok(head)
  assert.equal(head.classList.contains('m-chathead'), false)
  assert.equal(m.find('.m-head .m-title').textContent, '通知')
  const pic = m.find('.m-head .m-me .m-pic')
  assert.equal(pic.getAttribute('src'), AVATAR)
  assert.ok(pic.classList.contains('st-online'))
  m.find('.m-head .m-me').click()
  assert.equal(m.emitted('avatar').length, 1)
  m.unmount()
})

test('_5423_通知頁頁首沒有頭像時不出現頭像按鈕也不留空洞', () => {
  const m = mountComponent(AsnNoticePage, { me: null })
  assert.equal(m.find('.m-head .m-title').textContent, '通知')
  assertNoEl(m, '.m-head .m-me')
  m.unmount()
})

test('_5423_守門_通知頁不再手寫頁首_掛載處傳頭像並接開設定_頁首標題落在樣式表的非對話頁首規則', () => {
  const src = read('ui/parts/notice-page.mjs')
  assert.equal(/<header/.test(src), false)
  assert.match(src, /<asn-phone-head :avatar="meAv"[^>]*:title="NOTICE_LABEL" @avatar="\$emit\('avatar'\)"><template #right>[^`]*?<\/template><\/asn-phone-head>/)
  assert.match(src, /emits: \[[^\]]*'avatar'/)
  const html = read('ui/pages/list/list.html')
  const at = html.indexOf('<asn-notice-page ')
  const tag = html.slice(at, html.indexOf('</asn-notice-page>', at))
  assert.match(tag, /:me-av="meAv"/)
  assert.match(tag, /@avatar="pickTop\('settings'\)"/)
  const settings = html.match(/<asn-phone-head v-if="paneOnly !== ''" :avatar="meAv"[^>]*title="設定"[^>]*>/)[0]
  assert.match(settings, /@avatar="pickTop\('settings'\)"/)
  const css = read('ui/themes/shared/skin-common.css')
  assert.ok(css.includes(':root[data-skin="modern"] .m-head:not(.m-chathead) .m-title,:root[data-skin="line"] .m-head:not(.m-chathead) .m-title{font-size:22px;font-weight:700}'))
})
