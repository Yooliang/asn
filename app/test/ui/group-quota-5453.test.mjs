import { test } from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { offlineNames, offlineView, quotaOutNames, roomHeadList } from '../../ui/lib/rooms/group-offline.mjs'
import { roomItems, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { OfflineMenuButton } from '../../ui/lib/chat/actionbar.mjs'
import { mountComponent } from '../helpers/render.mjs'

const me = { key: '~u:me', name: '我', member_kind: 'human', kind: 'owner', mine: true }
const ai = (key, name, online, extra = {}) => ({ key, name, member_kind: 'ai', kind: 'window', mine: true, engine: 'claude', online, ...extra })
const MEMBERS = [me, ai('H~甲', '甲', true), ai('H~乙', '乙', true, { quota_out: true }), ai('H~丙', '丙', false), ai('H~丁', '丁', false, { quota_out: true }), ai('H~戊', '戊', true, { quota_out: true })]

test('#5453 額度用完的名單：只收 AI 成員、後台標了 quota_out 的；離線的成員不重複算（算離線）', () => {
  assert.deepEqual(quotaOutNames(MEMBERS).map(n => n.key), ['H~乙', 'H~戊'])
  assert.ok(quotaOutNames(MEMBERS).every(n => n.reason === 'quota'))
  assert.deepEqual(quotaOutNames([me, { ...me, quota_out: true }, ai('H~a', 'a', true, { quota_out: 'yes' })]), [])
  for (const bad of [undefined, null, 'x', 5, {}, [null, 1, { key: '' }]]) assert.deepEqual(quotaOutNames(bad), [])
})

test('#5453 沒有人額度用完（舊後台沒給欄位也一樣）：畫面跟以前完全一樣', () => {
  const old = MEMBERS.map(({ quota_out, ...m }) => m)
  assert.deepEqual(quotaOutNames(old), [])
  const v = offlineView(roomHeadList({ offline: offlineNames(old), quotaOut: quotaOutNames(old) }))
  assert.equal(v.label, '2 人離線')
  assert.equal(v.title, '目前沒有連線的成員')
  assert.equal(v.menu, '離線的成員')
  assert.deepEqual(v.items.map(i => i.label), ['丙', '丁'])
  assert.equal(offlineView(roomHeadList({ offline: [], quotaOut: [] })), null)
})

test('#5453 只有額度用完：按鈕寫「N 人額度用完」，名單列出是哪幾位，能點跳一對一', () => {
  const only = [me, ai('H~乙', '乙', true, { quota_out: true }), ai('H~戊', '戊', true, { quota_out: true }), ai('H~甲', '甲', true)]
  const v = offlineView(roomHeadList({ offline: offlineNames(only), quotaOut: quotaOutNames(only) }))
  assert.equal(v.label, '2 人額度用完')
  assert.equal(v.aria, '2 人額度用完，查看是哪幾位')
  assert.equal(v.title, '額度用完、暫時不會回應的成員')
  assert.equal(v.menu, '額度用完的成員')
  assert.deepEqual(v.items, [{ key: 'H~乙', label: '乙' }, { key: 'H~戊', label: '戊' }])
})

test('#5453 離線與額度用完都有：一顆按鈕合寫兩個數字，名單每列標明原因，離線的排前面', () => {
  const v = offlineView(roomHeadList({ offline: offlineNames(MEMBERS), quotaOut: quotaOutNames(MEMBERS) }))
  assert.equal(v.label, '2 人離線、2 人額度用完')
  assert.deepEqual(v.items.map(i => i.label), ['丙（離線）', '丁（離線）', '乙（額度用完）', '戊（額度用完）'])
  assert.deepEqual(v.items.map(i => i.key), ['H~丙', 'H~丁', 'H~乙', 'H~戊'])
  assert.equal(v.title, '沒有連線或額度用完的成員')
})

test('#5453 名單上的群組列帶得出額度用完的成員（桌面與手機同一份）；額度恢復（後台不再帶欄位）就消失', () => {
  const room = { id: 'g1', name: '群', members: MEMBERS, last_seq: 1 }
  const [row] = roomItems([room])
  assert.deepEqual(row.quotaOut.map(n => n.key), ['H~乙', 'H~戊'])
  assert.deepEqual(row.offline.map(n => n.key), ['H~丙', 'H~丁'])
  const [back] = roomItems([{ ...room, members: MEMBERS.map(({ quota_out, ...m }) => m) }])
  assert.deepEqual(back.quotaOut, [])
})

test('#5453 桌面群組頂端的按鈕：額度用完的成員出現在按鈕與名單裡，點名單的列把成員鍵交給上層', async () => {
  const names = roomHeadList({ offline: offlineNames(MEMBERS), quotaOut: quotaOutNames(MEMBERS) })
  const m = mountComponent(OfflineMenuButton, { names })
  try {
    assert.equal(m.find('.mbtn-offline').textContent.trim(), '2 人離線、2 人額度用完')
    await m.trigger(m.find('.mbtn-offline'), 'click')
    const rows = [...m.document.body.querySelectorAll('.offline-menu .menu-note')]
    assert.deepEqual(rows.map(r => r.textContent.trim()), ['丙（離線）', '丁（離線）', '乙（額度用完）', '戊（額度用完）'])
    assert.equal(m.document.body.querySelector('.offline-menu').getAttribute('aria-label'), '離線或額度用完的成員')
    await m.trigger(rows[2], 'click')
    assert.deepEqual(m.emitted('pick').map(a => a[0]), ['H~乙'])
  } finally { m.unmount() }
})

test('#5453 接線：電腦群組頂端、手機窄版標頭、名單的群組列都走同一份清單；選單的無障礙名稱跟著畫面文字', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.match(read('lib/chat/actionbar.mjs'), /const offlineNames = computed\(\(\) => \(isRoom\.value \? roomHeadList\(props\.friend\) : \[\]\)\)/)
  assert.match(read('pages/list/use-narrow-chat.mjs'), /offlineView\(roomHeadList\(friend\.value\)\)/)
  assert.match(read('lib/chat/actionbar.mjs'), /role="group" :aria-label="view\.menu"/)
  assert.match(read('parts/phone-frame.mjs'), /role="group" :aria-label="view\.offline\.menu"/)
})

test('#5453 整條路：後台成員清單 → 名單的群組列 → 群組標頭用的物件 → 按鈕文字（只有額度用完時也有按鈕）', () => {
  const onlyQuota = [me, ai('H~乙', '乙', true, { quota_out: true }), ai('H~戊', '戊', true, { quota_out: true }), ai('H~甲', '甲', true)]
  const headOf = members => { const [row] = roomItems([{ id: 'g1', name: '群', members, last_seq: 1 }]); return offlineView(roomHeadList(roomPseudoFriend(row))) }
  assert.equal(headOf(onlyQuota).label, '2 人額度用完')
  assert.equal(headOf(MEMBERS).label, '2 人離線、2 人額度用完')
  assert.deepEqual(headOf(MEMBERS).items.map(i => i.key), ['H~丙', 'H~丁', 'H~乙', 'H~戊'])
  assert.equal(headOf([me, ai('H~甲', '甲', true)]), null)
  assert.deepEqual(roomPseudoFriend({ chatId: 'x', name: 'n', count: 1 }).quotaOut, [], '舊資料沒有這欄也不當掉')
})

test('#5477 窄版標頭：離線與額度用完合寫時分成兩行，各自一個 span；只有一種時一行；合起來的字等於整句', async () => {
  const both = offlineView(roomHeadList({ offline: offlineNames(MEMBERS), quotaOut: quotaOutNames(MEMBERS) }))
  assert.deepEqual(both.lines, ['2 人離線、', '2 人額度用完'])
  assert.equal(both.lines.join(''), both.label)
  const only = offlineView(roomHeadList({ offline: offlineNames([me, ai('H~丙', '丙', false)]), quotaOut: [] }))
  assert.deepEqual(only.lines, ['1 人離線'])
  const { AsnPhoneChatHead } = await import('../../ui/parts/phone-frame.mjs')
  const { narrowHeadView } = await import('../../ui/lib/roster/narrow-chat-view.mjs')
  const friend = { id: 'room:g1', nick: '測試群', psm: '12 位成員', status: 'online', room: true, group: true, device: '', agent: '', node: '' }
  const mount = off => mountComponent(AsnPhoneChatHead, { friend, avatar: 'data:image/png;base64,AAAA', view: narrowHeadView({ friend, skin: 'line', offline: off }), offlineOpen: false })
  const m2 = mount(both)
  try {
    const btn = m2.find('.m-offline-btn')
    assert.ok(btn.className.includes('is-multi'))
    assert.deepEqual([...btn.querySelectorAll('.m-offline-line')].map(e => e.textContent), ['2 人離線、', '2 人額度用完'])
  } finally { m2.unmount() }
  const m1 = mount(only)
  try {
    const btn = m1.find('.m-offline-btn')
    assert.equal(btn.className.includes('is-multi'), false)
    assert.equal(btn.textContent.trim(), '1 人離線')
  } finally { m1.unmount() }
})

test('#5477 樣式：兩行的按鈕縮小字級並直排；人數讓位給群組名（人數先縮、現代外觀群組名至少留三個字）', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/shared/skin-common.css', import.meta.url), 'utf8')
  const line = fs.readFileSync(new URL('../../ui/themes/line/line.css', import.meta.url), 'utf8')
  assert.match(css, /\.m-offline-btn\.is-multi[^{]*\{display:flex;flex-direction:column;/)
  assert.match(css, /\.m-plate-head \.m-plate-count[^{]*\{flex:0 100 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/)
  const modern = fs.readFileSync(new URL('../../ui/themes/modern/modern.css', import.meta.url), 'utf8')
  assert.match(modern, /data-skin="modern"\] \.m-plate-head \.m-plate-name\{min-width:3\.5em\}/)
  assert.match(line, /\.m-plate-head \.m-plate-count\{flex:0 100 auto;min-width:0;/)
})
