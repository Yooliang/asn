import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { MY_STATUS_OPTIONS as MY_STATUS } from '../../ui/lib/partner/partner-status.mjs'
import { AsnProfilePanel } from '../../ui/parts/profile-panel.mjs'
import { WEB_LOCK_TEXT } from '../../ui/lib/settings/web-lock.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const from = html.indexOf('<div class="me" v-if="paneOnly === \'\'">')
const ME = html.slice(from, html.indexOf('<asn-banner-host>', from))

async function head(headLock) {
  let opened = 0
  const m = mountComponent({
    template: ME,
    setup: () => {
      const { reactive, ref } = globalThis.Vue
      return {
        paneOnly: '', me: reactive({ status: 'online', psm: '' }), avMenu: ref(true), avFile: { click: () => { opened++ } }, avBusy: false, avMsg: '', avPressOf: () => ({}), meAv: '', selfHasUpload: false,
        removeAvatar() {}, selfDeviceName: '測試機', MY_STATUS, caps: {}, termWaitCount: 0, openLaunchPicker() {}, nowPlayingText: '', headLock,
      }
    },
  })
  await m.nextTick()
  const pic = m.find('.me-dp'), psm = m.find('.psm-input')
  return { m, pic, psm, opened: () => opened }
}

test('#7109 網頁版名單最上面：大頭貼按不下去也沒有換圖選單，個人訊息不能打字，都說得出要去哪裡改', async () => {
  const h = await head(WEB_LOCK_TEXT)
  try {
    await h.m.trigger(h.pic, 'click')
    assert.equal(h.opened(), 0)
    assertNoEl(h.m, '.av-menu')
    assert.equal(h.pic.getAttribute('data-tip'), WEB_LOCK_TEXT.avatar)
    assert.equal(h.pic.getAttribute('aria-label'), WEB_LOCK_TEXT.avatar)
    assert.equal(h.psm.disabled, true)
    assert.match(h.psm.getAttribute('placeholder'), /手機或電腦/)
    assert.equal(h.psm.getAttribute('title'), WEB_LOCK_TEXT.psm)
    assert.equal(h.m.find('.status-sel').getAttribute('title'), WEB_LOCK_TEXT.status)
    assert.equal(h.m.find('.status-sel').disabled, false)
  } finally { h.m.unmount() }
})

test('#7109 電腦版照舊：按大頭貼開檔案選擇器、右鍵選單在、個人訊息可以打字', async () => {
  const h = await head(null)
  try {
    assert.ok(h.m.find('.av-menu'))
    await h.m.trigger(h.pic, 'click')
    assert.equal(h.opened(), 1)
    assert.equal(h.pic.getAttribute('data-tip'), '點一下換大頭貼')
    assert.equal(h.psm.disabled, false)
    assert.equal(h.psm.getAttribute('placeholder'), '<輸入個人訊息>')
    assert.equal(h.m.find('.status-sel').getAttribute('title'), null)
  } finally { h.m.unmount() }
})

test('#7109 只有網頁版鎖住，用的是設定「個人」頁同一份說明', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /headLock: isWeb \? WEB_LOCK_TEXT : null/)
})

test('#7109 設定「個人」頁也寫狀態不會傳給好友，只有網頁版寫', () => {
  for (const [locked, want] of [[true, true], [false, false]]) {
    const m = mountComponent(AsnProfilePanel, { layout: 'stack', locked, statusOptions: MY_STATUS, statusValue: 'online' })
    try { assert.equal(m.findAll('.m-form small').some(el => el.textContent === WEB_LOCK_TEXT.status), want) } finally { m.unmount() }
  }
})
