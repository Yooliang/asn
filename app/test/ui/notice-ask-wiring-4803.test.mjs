import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { withoutAsn } from '../../ui/lib/roster/roster.mjs'
import { waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { buildLocalNotices, ASK_KIND } from '../../ui/lib/notice/notice-local.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'

const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const line = src.split('\n').find(l => l.startsWith('export const localNotices = '))

function localNoticesOf(friends, pendingRows = []) {
  assert.ok(line, 'core-roster.mjs 找不到 localNotices')
  const deps = {
    computed: Vue.computed, askQuiet: { has: () => false }, buildLocalNotices, withoutAsn, waitsChoice, friends: Vue.ref(friends), pendingRows: Vue.ref(pendingRows),
    launchUnseen: { st: { pending: null } }, keyless: {}, unnumberedList: Vue.ref([]), nodeNames: Vue.ref({}), localDismiss: { st: {} }, noticeD: { st: { list: [] } },
  }
  return new Function(...Object.keys(deps), `${line.replace(/^export /, '')}\nreturn localNotices`)(...Object.values(deps))
}

const wait = { id: 'a1', nick: '小甲', status: 'idle', awaiting: true }
const calm = { id: 'a2', nick: '小乙', status: 'idle', awaiting: false }
const gone = { id: 'a3', nick: '小丙', status: 'offline', awaiting: true }
const room = { id: 'g1', nick: '群組', room: true, awaiting: true }

test('#4803 通知頁的「等待選擇」只列真的在等的那位：不等的、離線的、群組都不列；不等了就消失', () => {
  const friends = Vue.ref([wait, calm, gone, room])
  const rows = localNoticesOf(friends.value)
  assert.deepEqual(rows.value.filter(r => r.kind === ASK_KIND).map(r => [r.title, r.friendId, r.actions[0].label]), [['小甲 等待選擇', 'a1', '前往']])
  assert.equal(rows.value.length, 1)
  const after = localNoticesOf([{ ...wait, awaiting: false }, calm, gone, room])
  assert.deepEqual(after.value, [])
})

test('#4594 還沒進名單的暫時列在等選擇：通知頁清單也有一則「等待選擇／前往」，不再等就消失；名單那位同時在等不重複', () => {
  const waiting = STUCK_SCREENS.find(x => x.code === 'permission').label
  const row = { ...pendingFriend({ node: 'w', device: '辦公室', name: '小甲', profileId: 'claude', mode: 'window', t0: 1 }), stuck: 'permission', psm: waiting }
  const listed = { id: 'w/p_0123456789abcdef0123', node: 'w', partnerId: 'p_0123456789abcdef0123', agent: '小甲', nick: '小甲', status: 'idle', awaiting: true }
  const both = localNoticesOf([listed], [row])
  assert.deepEqual(both.value.filter(r => r.kind === ASK_KIND).map(r => [r.title, r.friendId, r.actions[0].label]),
    [['小甲 等待選擇', listed.id, '前往']], '名單那位＋暫時列都在等只列一則，friendId 是名單那位')
  const rows = localNoticesOf([], [row, row])
  assert.deepEqual(rows.value.filter(r => r.kind === ASK_KIND).map(r => [r.title, r.friendId, r.actions[0].label]),
    [['小甲 等待選擇', row.id, '前往']], '還沒進名單只列暫時列那則，重複的暫時列不列兩則')
  const after = localNoticesOf([], [{ ...row, stuck: '', psm: '' }])
  assert.deepEqual(after.value, [], '不再等了就沒有')
})

test('#4803 守門：核心把名單與暫時列裡等你選的夥伴交給本機通知（拿掉這條接線，通知頁就看不到誰在等）', () => {
  assert.match(line, /buildLocalNotices\(\{ asks: withoutAsn\(\[\.\.\.friends\.value, \.\.\.pendingRows\.value\]\)\.filter\(waitsChoice\)/)
})
