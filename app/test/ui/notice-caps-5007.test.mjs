import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { noticeFriend } from '../../ui/lib/notice/notice.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

async function rig(caps) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const { Vue } = probe
  const { useNarrowNotice } = await import('../../ui/parts/notice-page.mjs')
  const args = {
    paneOnly: Vue.ref('list'), tab: Vue.ref('notice'), fourthViewing: Vue.ref(false),
    friends: Vue.ref([noticeFriend({ unread: 1 })]), log: Vue.ref([]), devices: Vue.ref([]),
    roster: Vue.ref(null), unread: Vue.ref(0), markAllRead: () => {}, refreshRoster: () => {},
  }
  if (caps !== undefined) args.caps = caps
  try {
    return { api: useNarrowNotice(args), done: () => probe.unmount() }
  } catch (e) {
    probe.unmount()
    throw e
  }
}

test('#5007 通知頁對話看能力表：觸控鍵盤 Enter 換行、電腦沿用 Enter 送出', async () => {
  const phone = await rig(capsAndroid)
  assert.equal(phone.api.pane.enterSends, false, '手機通知頁對話 Enter 要換行，跟窄版對話一致')
  assert.equal(phone.api.pane.active, false)
  phone.done()
  const desk = await rig(capsDesktop)
  assert.equal(desk.api.pane.enterSends, undefined, '電腦不帶 enterSends，沿用 chat-pane 預設 Enter 送出')
  assert.equal(desk.api.pane.active, false)
  desk.done()
})

test('#5007 能力表沒傳到就丟錯，不靜默當成沒有觸控鍵盤', async () => {
  await assert.rejects(() => rig(undefined), /caps\.touchKeyboard/)
  await assert.rejects(() => rig({}), /caps\.touchKeyboard/)
  await assert.rejects(() => rig(null), /caps\.touchKeyboard/)
})

test('#5007 守門：notice-page 不再有 isPhone，list.js 把 caps 傳進 useNarrowNotice', () => {
  assert.doesNotMatch(read('ui/parts/notice-page.mjs'), /(?<![\w$])isPhone(?![\w$])/)
  assert.match(read('ui/pages/list/list.js'), /useNarrowNotice\(\{[\s\S]*?\bcaps, replaceState: replaceSt,/)
})
