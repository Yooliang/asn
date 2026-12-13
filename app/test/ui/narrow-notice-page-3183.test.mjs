import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NOTICE_ID, noticeFriend } from '../../ui/lib/notice/notice.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

async function narrowRig({ column = 'list', tabKey = 'notice', fourth = false, screen = null } = {}) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const { Vue } = probe
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  const { useNarrowNotice } = await import('../../ui/parts/notice-page.mjs')
  const paneOnly = Vue.ref(column), tab = Vue.ref(tabKey), unread = Vue.ref(1)
  const calls = { read: 0, roster: 0 }
  const log = Vue.ref([{ k: 'them', id: 'n1', t: Date.now(), kind: 'notice:login', node: 'Q', text: 'Claude 登入失效\n請重新登入' }])
  const api = useNarrowNotice({
    paneOnly, tab, fourthViewing: Vue.ref(fourth), friends: Vue.ref([noticeFriend({ unread: 1 })]), log, devices: Vue.ref([]), roster: Vue.ref(null), unread,
    markAllRead: () => { calls.read++; unread.value = 0 }, refreshRoster: () => { calls.roster++ }, screen,
  })
  const done = () => { probe.unmount(); if (before) Object.defineProperty(globalThis, 'Vue', before) }
  return { api, tab, calls, nextTick: Vue.nextTick, done }
}

test('_3183_窄版通知頁_看著就整個標已讀並補讀帳號列表_寬版_對話欄_內頁_別的分頁都不動', async () => {
  for (const over of [{ column: '' }, { column: 'chat' }, { fourth: true }, { tabKey: 'partners' }]) {
    const r = await narrowRig(over)
    await r.nextTick()
    assert.deepEqual(r.calls, { read: 0, roster: 0 }, JSON.stringify(over))
    r.done()
  }
  const r = await narrowRig({ tabKey: 'partners' })
  r.tab.value = 'notice'
  await r.nextTick()
  assert.deepEqual(r.calls, { read: 1, roster: 1 })
  assert.equal(r.api.chat.value.id, NOTICE_ID)
  assert.deepEqual(r.api.gos.value.map(g => [g.title, g.go.node]), [['Claude 登入失效', 'Q']], '去處列和手機同一套規則')
  assert.equal(r.api.pane.active, false)
  assert.equal(r.api.pane.enterSends, undefined)
  r.done()
})

test('_3183_通知頁元件_去處鈕與本機通知的事件原樣往外發_沒有通知時寫還沒有通知', async () => {
  const { AsnNoticePage } = await import('../../ui/parts/notice-page.mjs')
  const gos = [{ key: 'n1', title: '<b>登入失效</b>', go: { page: 'acct', label: '查看' } }]
  const m = mountComponent(AsnNoticePage, V => V.reactive({ gos }))
  assert.equal(m.find('.m-chathead .m-title').textContent, '通知')
  assert.equal(m.find('.empty-list').textContent, '還沒有通知。')
  assertNoEl(m, '.m-notice-go b')
  await m.trigger(m.find('.m-notice-go button'), 'click')
  assert.deepEqual(m.emitted('go').map(a => a[0]), [gos[0].go])
  m.unmount()
})

test('_3183_守門_電腦窄版掛和手機同一個通知頁元件_寬版與分開模式照舊是清單_手機樣式表在通知頁啟用', () => {
  const html = read('ui/pages/list/list.html'), js = read('ui/pages/list/list.js'), phone = read('ui/pages/m/m.html')
  const narrow = html.indexOf(`v-if="pageMount('notice') && paneOnly !== '' && !fourthViewing"`)
  assert.ok(narrow > 0 && narrow < html.indexOf(`<div class="list notice-list" v-if="tab === 'notice' && paneOnly === ''">`))
  assert.equal(html.split('<asn-notice-page ').length - 1, 1)
  assert.equal(phone.split('<asn-notice-page ').length - 1, 1)
  assert.match(js, /extraPhoneCss: \(\) => paneOnly\.value !== ''/)
  assert.match(js, /const narrowNotice = reactive\(useNarrowNotice\(\{/)
  assert.match(js, /app\.component\('asn-notice-page', AsnNoticePage\)/)
})

test('_3657_通知頁裡的對話也接上畫面物件_電腦窄版與手機通知分頁各一處', async () => {
  const screen = Object.freeze({ visible: () => true, onVisibility: () => () => {} })
  const r = await narrowRig({ screen })
  assert.equal(r.api.pane.screen, screen)
  r.done()
  assert.match(read('ui/pages/list/list.js'), /useNarrowNotice\(\{[\s\S]*?screen: listScreen,\s*\}\)/)
  assert.match(read('ui/pages/m/m.html'), /<asn-notice-page [\s\S]*?:pane="\{[^"]*screen: pageScreen \}"/)
})
