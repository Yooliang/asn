import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as mobile from '../../ui/lib/mobile/mobile.mjs'
import * as fourth from '../../ui/lib/mobile/mobile-fourth.mjs'
import * as narrowSettings from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage, guidePage, normalizePage, pageIcon, pageLayers, settingPage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const MOBILE_DIR = new URL('../../ui/lib/mobile/', import.meta.url)

test('#4854：舊導覽刪掉後沒人用的名稱不再匯出', () => {
  const gone = { 'mobile.mjs': [mobile, ['tabIndex', 'chatsUnread', 'noticeUnread']], 'mobile-fourth.mjs': [fourth, ['ACCT_NODE_MAX', 'fourthMsLeft', 'launchPage']] }
  for (const [file, [mod, names]] of Object.entries(gone)) {
    const back = names.filter(n => n in mod)
    assert.deepEqual(back, [], `${file} 又匯出了沒人用的：${back.join('、')}`)
  }
})

test('#4854：沒有畫面會開「開新夥伴」內頁，存檔裡留著的舊描述當成不合法', () => {
  for (const step of [1, 2, 3]) {
    const old = { kind: 'launch', step }
    assert.equal(normalizePage(old), null)
    assert.deepEqual(pageLayers(old), [])
    assert.equal(pageIcon(old), '')
    assert.equal(narrowSettings.narrowPageTitle(old, { phone: true }), '')
  }
})

test('#4854：名稱叫「導覽」的 mobile-nav.mjs 已經刪掉，內頁標題只從 narrow-settings.mjs 的 narrowPageTitle 拿', () => {
  assert.equal(fs.existsSync(new URL('mobile-nav.mjs', MOBILE_DIR)), false)
  assert.ok(!('pageTitle' in narrowSettings), '內頁標題不另外匯出一份，畫面一律叫 narrowPageTitle')
  const phone = { phone: true }
  assert.equal(narrowSettings.narrowPageTitle(settingPage('notify'), phone), '提醒與聲音')
  assert.equal(narrowSettings.narrowPageTitle(guidePage(), phone), '使用指引')
  assert.equal(narrowSettings.narrowPageTitle(acctPage('W'), phone), '設備')
})

test('#4854：設備內頁的機器名稱超過 200 字就當成設備列表', () => {
  assert.equal(acctPage('x'.repeat(200)).node, 'x'.repeat(200))
  assert.equal(acctPage('x'.repeat(201)).node, '')
})
