import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import fs from 'node:fs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { narrowChatPaneProps, narrowHeadView, narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneChatHead, AsnPhoneOpsSheet, PHONE_CHAT_HEAD_TEMPLATE, PHONE_OPS_TEMPLATE } from '../../ui/parts/phone-frame.mjs'
import { cases } from '../partner-menu-cases.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

export function sharedProblems(listSrc) {
  const problems = []
  if (!listSrc.includes('<asn-phone-chat-head')) problems.push('窄版沒用共用對話頁頭 AsnPhoneChatHead')
  if (!listSrc.includes('<asn-phone-ops-sheet')) problems.push('窄版沒用共用 ⋯ 選單 AsnPhoneOpsSheet')
  if (/class="m-plate"/.test(listSrc)) problems.push('窄版還留著名牌範本副本，頁頭應只在 phone-frame.mjs')
  if (/v-for="n in view\.notes"/.test(listSrc)) problems.push('窄版還留著 ⋯ 選單範本副本，選單應只在 phone-frame.mjs')
  return problems
}

const LIST = read('pages/list/list.html')

test('#3498 第 4 步：手機與窄版對話頁頭、⋯ 選單同一份共用元件，頁面不留副本', () => {
  assert.deepEqual(sharedProblems(LIST), [])
  assert.equal(fs.existsSync(new URL('../../ui/lib/roster/narrow-chat-head.mjs', import.meta.url)), false)
  assert.equal(fs.existsSync(new URL('../../ui/lib/roster/narrow-ops-sheet.mjs', import.meta.url)), false)
})

test('共用守門還原驗證：拿掉共用標籤、加回副本都抓得到', () => {
  assert.ok(sharedProblems(LIST.replace('<asn-phone-chat-head', '<header')).length > 0)
  assert.ok(sharedProblems(LIST.replace('<asn-phone-ops-sheet', '<div')).length > 0)
  assert.ok(sharedProblems(LIST + '<button class="m-plate"></button>').length > 0)
  assert.ok(sharedProblems(LIST + '<asn-note v-for="n in view.notes"></asn-note>').length > 0)
})

test('對話窗格固定參數照舊：窄版與手機同值', () => {
  const props = narrowChatPaneProps({ isPhone: true, touchKeyboard: capsAndroid.touchKeyboard })
  assert.equal(props.noBar, true)
  assert.equal(props.camera, true)
  assert.equal(props.phone, true)
  assert.equal(props.winMode, 'merged')
  assert.equal(props.hideBusyWarn, true)
  assert.equal(props.enterSends, false)
  assert.equal(props.active, false)
})

test('共用元件實際渲染：頁頭與選單掛得起來，置頂列只在給 pin 時出現', () => {
  const friend = cases()[0].friend
  const head = mountComponent(AsnPhoneChatHead, { friend, avatar: 'x', view: narrowHeadView({ friend, skin: 'line', hasOps: true }) })
  try { assert.ok(head.find('.m-head-more')) } finally { head.unmount() }
  const view = narrowOpsView({ friend, ctx: cases()[0].ctx, usage: { label: '用量' } })
  const sheet = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view, pin: { label: '置頂' } }))
  try {
    assert.ok(sheet.find('.usage-menu-item'))
    assert.ok(sheet.document.body.textContent.includes('置頂'))
  } finally { sheet.unmount() }
  const plain = scopeToBody(mountComponent(AsnPhoneOpsSheet, { view }))
  try { assert.equal(plain.document.body.textContent.includes('置頂'), false) } finally { plain.unmount() }
  assert.ok(PHONE_CHAT_HEAD_TEMPLATE.includes('m-plate'))
  assert.ok(PHONE_OPS_TEMPLATE.includes('v-for="n in view.notes"'))
})
