import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnRosterRow } from '../../ui/parts/roster-row.mjs'
import { AsnRoomAvatar } from '../../ui/lib/avatar/room-avatar.mjs'

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const avatar = () => ({ avatar: () => 'AV' })

test('_r5a_1763_守門_名單頁不再自刻夥伴列_終端列_群組列', () => {
  const html = read('ui/pages/list/list.html')
  assert.doesNotMatch(html, /class="buddy"/)
  assert.doesNotMatch(html, /class="buddy term-buddy"/)
  assert.doesNotMatch(html, /class="room-btn"/)
  assert.doesNotMatch(html, /class="l-time"|v-if="c\.unread"|v-if="x\.friend\.unread"/)
  assert.equal(html.match(/<asn-roster-row /g)?.length, 4)
  assert.match(read('ui/pages/list/list.js'), /app\.component\('asn-roster-row', AsnRosterRow\)/)
})

test('_r5a_1763_守門_長按與右鍵仍掛在列外的 li 上_詢問框留在 li 裡', () => {
  const html = read('ui/pages/list/list.html')
  assert.match(html, /<li v-for="c in g\.items"[^>]*v-bind="listRowPressOf\(/)
  assert.match(html, /<\/asn-roster-row>\s*<asn-ask-box /)
})

test('_r5a_1763_元件_夥伴列_名稱_狀態_未讀_待處理手勢_頭像槽', async () => {
  const m = mountComponent(AsnRosterRow, { name: '小良', note: '忙碌', psm: '心情', last: '最後一句', time: '12:30', unread: 3, tone: 'danger', offline: true, pending: true, on: true }, { slots: avatar() })
  const root = m.find('button')
  assert.deepEqual([...root.classList].sort(), ['buddy', 'offline', 'on', 'pending'])
  assert.equal(m.find('.b-nick').textContent, '小良')
  assert.equal(m.find('.b-st').textContent, '忙碌')
  assert.equal(m.find('.b-psm:not(.b-last)').textContent, '心情')
  assert.equal(m.find('.b-last').textContent, '最後一句')
  assert.equal(m.find('.l-time').textContent, '12:30')
  assert.equal(m.find('.unread').textContent, '3')
  assert.ok(m.find('.asn-waithand.is-danger'))
  assert.ok(root.textContent.includes('AV'))
  await m.trigger(root, 'click')
  assert.deepEqual(m.emitted('open'), [[]])
  m.unmount()
})

test('_r5a_1763_元件_沒有的欄位不畫_沒有未讀沒有手勢', () => {
  const m = mountComponent(AsnRosterRow, { name: '甲' })
  assert.equal(m.find('.unread'), null)
  assert.equal(m.find('.asn-waithand'), null)
  assert.equal(m.find('.l-time'), null)
  assert.equal(m.find('.b-psm'), null)
  assert.deepEqual([...m.find('button').classList], ['buddy'])
  m.unmount()
})

test('_r5a_1763_元件_群組列_人數_情境標籤_危險標籤_名稱可帶標記', () => {
  const m = mountComponent(AsnRosterRow, { name: '<b>群</b>', nameHtml: true, count: 5, ctx: { text: '八成', danger: true }, elev: { text: '提權', tip: '說明' }, psm: '<i>x</i>', psmHtml: true }, { slots: avatar() })
  assert.equal(m.find('.b-nick b').textContent, '群')
  assert.equal(m.find('.b-st').textContent, '(5 人)')
  assert.ok(m.find('.b-ctx.danger').textContent.includes('八成'))
  assert.equal(m.find('.b-elev').getAttribute('title'), '說明')
  assert.equal(m.find('.b-psm i').textContent, 'x')
  m.unmount()
})

test('_r5a_1763_元件_對話分頁的群組列保留 room-btn_未讀_釘選點與狀態點由頭像槽帶進來', async () => {
  const slots = { avatar: () => globalThis.Vue.h(AsnRoomAvatar, { name: '群組', pinned: true }) }
  const m = mountComponent(AsnRosterRow, { kind: 'room', name: '群組', count: 3, unread: 7, on: true, time: '昨天' }, { slots })
  assert.deepEqual([...m.find('button').classList].sort(), ['on', 'room-btn'])
  assert.equal(m.find('.unread').textContent, '7')
  assert.equal(m.find('.l-time').textContent, '昨天')
  assert.ok(m.find('.room-av-wrap .pin-dot'))
  assert.ok(m.find('.room-av.st-online'))
  assert.equal(m.find('.asn-waithand'), null)
  m.unmount()
})

test('_r5a_1763_元件_終端列_buddy term-buddy_標籤_沒有未讀與手勢', async () => {
  const m = mountComponent(AsnRosterRow, { kind: 'term', name: 'Claude', tag: '2', psm: '工作中' }, { slots: avatar() })
  assert.deepEqual([...m.find('button').classList].sort(), ['buddy', 'term-buddy'])
  assert.equal(m.find('.term-tag').textContent, '2')
  assert.equal(m.find('.b-nick').textContent, 'Claude')
  assert.equal(m.find('.b-psm').textContent, '工作中')
  assert.equal(m.find('.unread'), null)
  m.unmount()
})
