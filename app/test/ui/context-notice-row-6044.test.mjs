import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { createNotify } from '../../ui/lib/notice/notify.mjs'
import { createNoticeDStore } from '../../ui/lib/notice/notice-d-store.mjs'
import { buildLocalNotices, notifiedRows } from '../../ui/lib/notice/notice-local.mjs'
import { chatStateIn } from '../../ui/lib/notice/ask-box.mjs'
import { CONTEXT_NOTICE_KEY, CONTEXT_NOTICE_KIND, NOTICE_CATS, NOTICE_ID, filterNoticeRows, noticeCategory, noticeRows } from '../../ui/lib/notice/notice.mjs'
import { contextMessages, contextRows, mergeNoticeRows, noticeRowAction } from '../../ui/lib/notice/notice-context.mjs'
import { createFirstSeen, filterNoticeFeed, noticeFeed } from '../../ui/lib/notice/notice-feed.mjs'
import { AsnNoticeFeedList } from '../../ui/parts/notice-feed-list.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const T0 = 1_700_000_000_000
const FRIEND = { id: 'M1/p1', nick: '甲', status: 'busy', onRoster: true }
const GONE_NOTE = '這位夥伴已不在名單上'

const memory = () => {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}

function rig() {
  let clock = T0
  const store = createNoticeDStore({ storage: memory(), now: () => clock, watchStorage: () => () => {}, log: () => {} })
  const hub = createNotify({ sinks: { D: store.sink }, now: () => clock, log: () => {} })
  const say = (key, slots, friendId, at) => {
    clock = at
    const r = hub.notify(key, slots, { friendId, recordOnly: true })
    assert.equal(r.wroteD, true, `${key} 要寫進通知分頁記錄`)
  }
  return { store, say }
}

function filled() {
  const r = rig()
  r.say('context_near_full', { peer: '甲', pct: 85 }, FRIEND.id, T0 + 1000)
  r.say('context_near_full', { peer: '乙', pct: 90 }, 'M9/gone', T0 + 2000)
  r.say('context_near_full', { peer: '乙', pct: 90 }, 'M9/gone', T0 + 2100)
  r.say('copy_failed', {}, '', T0 + 2500)
  r.say('context_near_full', { peer: '甲', pct: 92 }, FRIEND.id, T0 + 4000)
  r.say('context_near_full', { peer: '甲', pct: 92 }, FRIEND.id, T0 + 4100)
  return r
}

const LINES = {
  a85: '甲 的上下文已用 85%，快要壓縮了',
  b90: '乙 的上下文已用 90%，快要壓縮了',
  a92: '甲 的上下文已用 92%，快要壓縮了',
}
const chatState = chatStateIn([FRIEND])

test('#6044 contextMessages：只挑快滿通知、由舊到新、副標與去處照夥伴在不在名單', () => {
  const { store } = filled()
  assert.equal(store.st.list.length, 4, '三種快滿通知加一則別種通知都在記錄裡')
  const msgs = contextMessages(store.st.list, { chatState })
  assert.deepEqual(msgs.map(m => m.text), [
    LINES.a85,
    `${LINES.b90}\n共 2 次，${GONE_NOTE}`,
    `${LINES.a92}\n共 2 次`,
  ])
  assert.deepEqual(msgs.map(m => m.t), [T0 + 1000, T0 + 2100, T0 + 4100])
  assert.ok(msgs.every(m => m.k === 'them' && m.kind === CONTEXT_NOTICE_KIND && m.id.startsWith('local:context:')))
  const go = { page: 'chat', label: '前往對話', friendId: FRIEND.id }
  assert.deepEqual(msgs.map(m => m.go ?? null), [go, null, go])
})

test('#6044 contextMessages：沒傳 chatState、或記錄沒有夥伴代號，一律當不在名單並寫原因', () => {
  const { store } = filled()
  const none = contextMessages(store.st.list)
  assert.ok(none.every(m => m.go === undefined))
  assert.ok(none.every(m => m.text.split('\n').at(-1).endsWith(GONE_NOTE)))
  const r = rig()
  r.say('context_near_full', { peer: '丙', pct: 88 }, '', T0 + 10)
  const [m] = contextMessages(r.store.st.list, { chatState: () => true })
  assert.equal(m.go, undefined, '空的夥伴代號不能拿去問名單')
  assert.equal(m.text, `丙 的上下文已用 88%，快要壓縮了\n${GONE_NOTE}`)
})

test('#6044 contextMessages：壞資料略過不丟錯，不改傳進來的清單', () => {
  const { store } = filled()
  const real = store.st.list.find(e => e.key === CONTEXT_NOTICE_KEY)
  const bad = [null, undefined, 7, { key: CONTEXT_NOTICE_KEY, dkey: 'a', text: '沒有時間', at: 'x' }, { key: CONTEXT_NOTICE_KEY, dkey: 'b', at: 5 }, { key: CONTEXT_NOTICE_KEY, dkey: 'c', text: '  ', at: 5 }, { key: CONTEXT_NOTICE_KEY, text: '沒有鍵', at: 5 }, { key: 'copy_failed', dkey: 'd', text: '別種', at: 5 }]
  const input = [...bad, real]
  const copy = JSON.stringify(input)
  assert.deepEqual(contextMessages(input, { chatState }).map(m => m.t), [real.at])
  assert.equal(JSON.stringify(input), copy)
  assert.deepEqual(contextMessages(undefined), [])
  assert.deepEqual(contextMessages('壞的'), [])
})

test('#6044 本機通知卡片：快滿通知不再走卡片，其餘種類照舊', () => {
  const { store } = filled()
  const rows = notifiedRows(store.st.list, T0 + 5000)
  assert.deepEqual(rows.map(r => r.title), ['複製沒有成功，請手動選取'])
  const built = buildLocalNotices({ notified: store.st.list, now: T0 + 5000 })
  assert.deepEqual(built.filter(r => r.kind === 'notify').map(r => r.title), ['複製沒有成功，請手動選取'])
  assert.ok(!built.some(r => /快要壓縮/.test(r.title)))
})

test('#6044 分類：快滿通知歸「交接」，其他分類看不到，長得像的種類不算', () => {
  assert.equal(noticeCategory(CONTEXT_NOTICE_KIND), 'handoff')
  assert.equal(noticeCategory('notice:compact'), 'handoff')
  assert.equal(noticeCategory('local:contexts'), 'other')
  assert.equal(noticeCategory('local:context:x'), 'other')
  const { store } = filled()
  const rows = contextRows(store.st.list, { chatState })
  assert.equal(rows.length, 3)
  assert.ok(rows.every(r => r.cat === 'handoff'))
  for (const cat of ['all', 'handoff']) assert.equal(filterNoticeRows(rows, cat).length, 3, cat)
  for (const cat of ['stuck', 'login', 'quota', 'security', 'other']) assert.equal(filterNoticeRows(rows, cat).length, 0, cat)
  const feed = noticeFeed([], { context: store.st.list, firstSeen: createFirstSeen(), now: T0 + 9000, goOpts: { chatState } })
  assert.equal(filterNoticeFeed(feed, 'handoff').length, 3)
  assert.equal(filterNoticeFeed(feed, 'other').length, 0)
  assert.equal(filterNoticeFeed(feed, 'stuck').length, 0)
})

const LOG = [
  { k: 'them', id: 'b1', t: T0 + 1500, kind: 'notice:login', node: 'Q', text: '登入失效\n請重新登入' },
  { k: 'them', id: 'b2', t: T0 + 3500, kind: 'notice:compact', text: '交接完成\n新視窗已接手' },
]

test('#6044 窄版對話：快滿通知照時間穿插在後台通知中間，不產生本機卡片，去處跟著名單走', () => {
  const { store } = filled()
  const feed = noticeFeed(LOG, { context: store.st.list, firstSeen: createFirstSeen(), now: T0 + 9000, goOpts: { chatState } })
  assert.deepEqual(feed.map(m => m.text.split('\n')[0]), [LINES.a85, '登入失效', LINES.b90, '交接完成', LINES.a92])
  assert.ok(!feed.some(m => m.k === 'local'))
  assert.deepEqual(feed.filter(m => m.kind === CONTEXT_NOTICE_KIND).map(m => m.go?.friendId ?? null), [FRIEND.id, null, FRIEND.id])
  assert.deepEqual(filterNoticeFeed(feed, 'handoff').map(m => m.text.split('\n')[0]), [LINES.a85, LINES.b90, '交接完成', LINES.a92])
  const noGo = noticeFeed(LOG, { context: store.st.list, firstSeen: createFirstSeen(), now: T0 + 9000 })
  assert.ok(noGo.filter(m => m.kind === CONTEXT_NOTICE_KIND).every(m => m.go === undefined))
  const plain = noticeFeed(LOG, { firstSeen: createFirstSeen(), now: T0 + 9000 })
  assert.deepEqual(plain.map(m => m.id), ['b1', 'b2'], '沒傳 context 時跟原本一樣')
})

test('#6044 電腦清單：合併兩段不重排後台列，點列的三種結果', () => {
  const { store } = filled()
  const back = noticeRows(LOG)
  const ctx = contextRows(store.st.list, { chatState })
  assert.deepEqual(back.map(r => r.key), ['b2', 'b1'])
  assert.deepEqual(ctx.map(r => r.title), [LINES.a92, LINES.b90, LINES.a85])
  const merged = mergeNoticeRows(back, ctx)
  assert.deepEqual(merged.map(r => r.title), [LINES.a92, '交接完成', LINES.b90, '登入失效', LINES.a85])

  const zero = noticeRows([{ k: 'them', id: 'z1', t: T0 + 1500, text: '甲' }, { k: 'them', id: 'z0', t: 0, text: '乙' }, { k: 'them', id: 'z2', t: T0 + 3500, text: '丙' }])
  const out = mergeNoticeRows(zero, ctx)
  assert.deepEqual(out.filter(r => !r.kind).map(r => r.key), zero.map(r => r.key), '後台列的先後不能被動')
  assert.deepEqual(out.filter(r => r.kind === CONTEXT_NOTICE_KIND).map(r => r.key), ctx.map(r => r.key), '快滿通知自己的先後不變')
  assert.deepEqual(mergeNoticeRows(back, []), back)
  assert.deepEqual(mergeNoticeRows([], ctx), ctx)

  const key = t => ctx.find(r => r.title === t).key
  assert.deepEqual(noticeRowAction(merged, key(LINES.a92)), { kind: 'chat', friendId: FRIEND.id })
  assert.deepEqual(noticeRowAction(merged, key(LINES.b90)), { kind: 'none' })
  assert.equal(noticeRowAction(merged, 'b1'), null, '後台通知照原本的路')
  assert.equal(noticeRowAction(merged, '不存在'), null)
  assert.equal(noticeRowAction(undefined, 'b1'), null)
})

test('#6044 電腦清單的列：跟其他通知同一種列，沒有未讀點，夥伴不在名單時整列變灰', async () => {
  const { store } = filled()
  const rows = mergeNoticeRows(noticeRows(LOG), contextRows(store.st.list, { chatState }))
  const m = mountComponent(AsnNoticeFeedList, { cats: NOTICE_CATS, rows })
  const btns = m.findAll('.nt-row')
  assert.equal(btns.length, 5)
  assert.deepEqual(btns.map(b => b.querySelector('.b-nick').textContent), [LINES.a92, '交接完成', LINES.b90, '登入失效', LINES.a85])
  assert.ok(btns.every(b => b.querySelector('.nt-time').textContent.trim() !== ''))
  assertNoEl(m, '.nt-dot')
  assert.deepEqual(btns.map(b => b.disabled), [false, false, true, false, false])
  assert.equal(btns[0].querySelector('.b-psm').textContent, '共 2 次')
  assert.equal(btns[2].querySelector('.b-psm').textContent, `共 2 次，${GONE_NOTE}`)
  assert.ok(btns[4].querySelector('.b-psm') === null, '沒有副標就不畫')
  await m.trigger(btns[0], 'click')
  assert.deepEqual(m.emitted('open'), [[rows[0].key]])
  m.unmount()
})

async function narrowRig({ friends = [], context = null } = {}) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const { Vue } = probe
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  const { useNarrowNotice } = await import('../../ui/parts/notice-page.mjs')
  const api = useNarrowNotice({
    paneOnly: Vue.ref('list'), tab: Vue.ref('partners'), fourthViewing: Vue.ref(false), friends: Vue.ref(friends), log: Vue.ref(LOG), devices: Vue.ref([]), roster: Vue.ref(null),
    unread: Vue.ref(0), markAllRead: () => {}, refreshRoster: () => {}, caps: capsDesktop,
    ...(context ? { context: Vue.ref(context) } : {}),
  })
  const done = () => { probe.unmount(); if (before) Object.defineProperty(globalThis, 'Vue', before) }
  return { api, done }
}

test('#6044 窄版通知頁接線：context 進得了對話，沒有「通知」對話、只有快滿記錄時也畫得出來', async () => {
  const { store } = filled()
  const withIt = await narrowRig({ friends: [FRIEND], context: store.st.list })
  assert.equal(withIt.api.chat.value.id, NOTICE_ID, '沒有通知對話、有快滿記錄：用固定的通知對話')
  const bubbles = withIt.api.log.value.filter(m => m.kind === CONTEXT_NOTICE_KIND)
  assert.deepEqual(bubbles.map(m => m.text.split('\n')[0]), [LINES.a85, LINES.b90, LINES.a92])
  assert.deepEqual(bubbles.map(m => m.go?.friendId ?? null), [FRIEND.id, null, FRIEND.id], '去處跟著名單走（chatState 有轉傳）')
  assert.ok(!withIt.api.log.value.some(m => m.k === 'local'))
  withIt.done()

  const without = await narrowRig({ friends: [FRIEND] })
  assert.equal(without.api.chat.value, null, '沒傳 context、沒有通知對話：跟原本一樣是空的')
  assert.deepEqual(without.api.log.value.map(m => m.id), ['b1', 'b2'])
  without.done()

  const empty = await narrowRig({ friends: [FRIEND], context: [] })
  assert.equal(empty.api.chat.value, null)
  empty.done()
})

test('#6044 守門：窄版與寬版的接線都在，空清單判斷看合併後的清單', () => {
  const list = read('ui/pages/list/list.js')
  assert.match(list, /locals: localNotices, context: computed\(\(\) => noticeD\.st\.list\), devices:/, '窄版把快滿記錄傳給通知頁')
  assert.match(list, /localConfirm, localNotices, logs, noticeD, wideLogs,/, 'list.js 要從 core-roster 取 noticeD')
  assert.match(list, /markAllNotices, noticeAll, noticeListAll,/, 'list.js 要取 noticeListAll')
  assert.match(list, /noticeShown, noticeAll, noticeListAll, noticeUnreadN,/, 'list.js 要把 noticeListAll 交給畫面')
  const open = read('ui/pages/list/chat-open.mjs')
  assert.match(open, /export const noticeListAll = computed\(\(\) => mergeNoticeRows\(noticeAll\.value, contextRows\(noticeD\.st\.list, \{ chatState: chatStateIn\(friends\.value\) \}\)\)\)/)
  assert.match(open, /export const noticeShown = computed\(\(\) => filterNoticeRows\(noticeListAll\.value, noticeView\.cat\)\)/)
  assert.match(open, /export const noticeAll = computed\(\(\) => noticeRows\(logs\[NOTICE_ID\]/, '未讀數與選取仍只看後台信')
  const body = open.slice(open.indexOf('export async function openNoticeRow'), open.indexOf('function openNoticeFromChat'))
  assert.match(body, /heldForKey\(\(\) => openNoticeRow\(key\)\)\) return\n {2}const act = noticeRowAction\(noticeListAll\.value, key\)\n {2}if \(act\?\.kind === 'chat'\) return openChat\(act\.friendId\)\n {2}if \(act\?\.kind === 'none'\) return\n {2}noticeView\.sel = key/)
  const html = read('ui/pages/list/list.html')
  assert.match(html, /noticeListAll\.length \|\| localNotices\.length \? '這一類目前沒有通知。'/)
  assert.match(html, /:empty-text="noticeListAll\.length \? '從左邊選一則通知。'/)
  assert.doesNotMatch(html, /noticeAll\.length/)
  assert.match(read('ui/parts/notice-feed-list.mjs'), /:disabled="r\.inert === true"/)
  assert.match(read('ui/parts/notice-page.mjs'), /context: context\?\.value \?\? \[\],\n {4}goOpts: \{/)
})
