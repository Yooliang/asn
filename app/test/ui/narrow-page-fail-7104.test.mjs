import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { AsnBannerHost, bannerHost } = await import('../../ui/lib/notice/banner-host.mjs')
const { installBanner } = await import('../../ui/lib/notice/notify-sinks.mjs')
const { notify, pageResult, withdraw } = await import('../../ui/lib/notice/notify.mjs')
const { CHAT_NOT_FOUND } = await import('../../ui/lib/web/web-chat-link.mjs')

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const column = (from, to) => { const a = html.indexOf(from); const b = html.indexOf(to, a); assert.ok(a > 0 && b > a, from); return html.slice(a, b) }
const LIST = column('<asn-banner-host></asn-banner-host>', '<nav class="top-tabs"')
const CHAT = column('<div class="chat-stack"', '<chat-pane ')

function mount(paneOnly, friend) {
  const { reactive } = probe.Vue
  const st = reactive({ paneOnly, narrow: { friend, stackClass: '', head: {}, offlineOpen: false, opsOpen: false, urlsOpen: false, usageOpen: false }, peerVerify: null })
  const m = mountComponent({
    components: { 'asn-banner-host': AsnBannerHost, 'asn-phone-chat-head': { template: '<h2>雯雯</h2>' }, 'asn-note': { template: '<i></i>' }, 'asn-status': { template: '<i></i>' }, 'asn-phone-ops-sheet': { template: '<i></i>' }, 'asn-urls-drawer': { template: '<i></i>' }, 'asn-dialog': { template: '<i></i>' }, 'usage-sheet': { template: '<i></i>' } },
    setup: () => ({ avOf: () => '', backToList: () => {}, ...probe.Vue.toRefs(st) }),
    template: `<div><section class="list-col">${LIST}</section><section class="chat-col">${CHAT}</div></section></div>`,
  })
  return { m, st, list: () => m.find('.list-col').textContent, chat: () => m.find('.chat-col').textContent }
}
installBanner({ component() {} })
const settle = async m => { await m.nextTick(); await m.nextTick() }

test('#7104 窄版停在夥伴或群組對話時，頁面失敗說明畫在對話頁標題下面，看得到、按得掉', async () => {
  for (const friend of [{ id: 'n/p_1', nick: '雯雯' }, { id: 'room:g1', nick: '讀書會' }, null]) {
    const v = mount('chat', friend)
    try {
      pageResult(CHAT_NOT_FOUND, 'fail')
      await settle(v.m)
      assert.ok(v.chat().includes(CHAT_NOT_FOUND), '整句都在，不會被截掉')
      if (friend) assert.ok(v.chat().indexOf('雯雯') < v.chat().indexOf(CHAT_NOT_FOUND), '在標題下面，不蓋住返回鈕')
      const ok = v.m.findAll('.chat-col button').find(b => b.textContent.trim() === '知道了')
      await v.m.trigger(ok, 'click')
      await settle(v.m)
      assert.ok(!v.chat().includes(CHAT_NOT_FOUND) && !v.list().includes(CHAT_NOT_FOUND), '兩邊是同一則，按掉就都沒有')
    } finally { v.m.unmount(); withdraw('page_failed') }
  }
})

test('#7104 名單頁、設定頁與寬版照舊只在名單上方一則，不會同一句出現兩次', async () => {
  for (const only of ['list', '']) {
    const v = mount(only, null)
    try {
      pageResult(CHAT_NOT_FOUND, 'fail')
      await settle(v.m)
      assert.ok(v.list().includes(CHAT_NOT_FOUND))
      assert.ok(!v.chat().includes(CHAT_NOT_FOUND), only || '寬版')
    } finally { v.m.unmount(); withdraw('page_failed') }
  }
})

test('#7104 一直掛著的狀態留在名單上方，不搬進對話頁；兩則同時在，對話頁寫的是剛失敗的那一則', async () => {
  const v = mount('chat', { id: 'n/p_1', nick: '雯雯' })
  try {
    notify('relogin_needed', { text: '這支手機要重新登入。' }, { onAction: () => {} })
    await settle(v.m)
    assert.ok(v.list().includes('要重新登入'))
    assert.ok(!v.chat().includes('要重新登入'))
    pageResult('封存沒有成功', 'fail')
    await settle(v.m)
    assert.ok(v.chat().includes('封存沒有成功') && !v.chat().includes('要重新登入'))
  } finally { v.m.unmount(); withdraw('page_failed'); withdraw('relogin_needed') }
  assert.equal(bannerHost.size(), 0)
})

test.after(() => probe.unmount())
