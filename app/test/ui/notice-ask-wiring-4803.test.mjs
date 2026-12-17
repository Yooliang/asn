import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { withoutAsn } from '../../ui/lib/roster/roster.mjs'
import { waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { buildLocalNotices, ASK_KIND } from '../../ui/lib/notice/notice-local.mjs'

const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const line = src.split('\n').find(l => l.startsWith('export const localNotices = '))

function localNoticesOf(friends) {
  assert.ok(line, 'core-roster.mjs 找不到 localNotices')
  const deps = {
    computed: Vue.computed, buildLocalNotices, withoutAsn, waitsChoice, friends: Vue.ref(friends),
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

test('#4803 守門：核心把名單裡等你選的夥伴交給本機通知（拿掉這條接線，通知頁就看不到誰在等）', () => {
  assert.match(line, /buildLocalNotices\(\{ asks: withoutAsn\(friends\.value\)\.filter\(waitsChoice\)/)
})
