import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { noticeFriend } from '../../ui/lib/notice/notice.mjs'
import { launchDeviceRows } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { launchDevices } from '../../ui/lib/mobile/mobile-launch.mjs'

const F = (node, device, status = 'online', extra = {}) => ({ id: `${node}/${extra.agent ?? 'a'}`, node, device, agent: 'a', nick: 'a', engine: 'claude', status, ...extra })
const ctxM = { signedIn: true, loaded: true, machines: { H: { node: 'H', online: true, launcher: { profiles: [{ id: 'claude', engine: 'claude', mode: 'background' }], cwd_allow: ['/x'] } }, W: { node: 'W', online: true, launcher: null } } }

const DESKTOP = [
  ['單台本機', () => launchDeviceRows([F('H', '家用機')], { selfNode: 'H' })],
  ['selfNode 不在名單', () => launchDeviceRows([F('W', '工作機')], { selfNode: 'H' })],
  ['selfNode 不在名單且 hosts 關', () => launchDeviceRows([F('W', '工作機')], { selfNode: 'H', hosts: false })],
  ['通知對話不列', () => launchDeviceRows([F('H', '家用機'), noticeFriend({ unread: 0 }), F('W', '工作機', 'offline')], { selfNode: 'H' })],
  ['已併進通知的舊列不列', () => launchDeviceRows([F('X', 'x', 'online', { mergedInto: 'notice:me' }), F('H', 'h')], { selfNode: 'H' })],
  ['永久移除', () => launchDeviceRows([F('H', 'h'), F('W', 'w'), F('G', 'g')], { selfNode: 'H', removed: ['W'] })],
  ['移除本機無效', () => launchDeviceRows([F('H', 'h'), F('W', 'w')], { selfNode: 'H', removed: ['H', 'W'] })],
  ['同一台多個夥伴視窗', () => launchDeviceRows([F('W', '工作機', 'offline', { agent: 'b' }), F('W', '改名後', 'online', { agent: 'c' }), F('H', 'h')], { selfNode: 'H' })],
  ['nodeNames 蓋過 device', () => launchDeviceRows([F('H', 'h'), F('W', 'w')], { selfNode: 'H', nodeNames: { W: '辦公室', H: '' } })],
  ['備援名字缺失', () => launchDeviceRows([F('H', ''), F('W', undefined), F('G', '   ')], { selfNode: 'H' })],
  ['withMembers 補名單成員', () => launchDeviceRows([F('H', 'h')], { selfNode: 'H', withMembers: true, nodeOrder: ['H', 'P', 'Q'], nodeNames: { P: 'Oppo' } })],
  ['withMembers 且成員被移除', () => launchDeviceRows([F('H', 'h')], { selfNode: 'H', withMembers: true, nodeOrder: ['H', 'P', 'Q'], removed: ['P'] })],
  ['nodeOrder 順序', () => launchDeviceRows([F('A', 'a'), F('B', 'b'), F('C', 'c'), F('H', 'h')], { selfNode: 'H', nodeOrder: ['C', 'H', 'A'] })],
  ['在線排序 none／stopped', () => launchDeviceRows([F('H', 'h'), F('B', 'b', 'none'), F('C', 'c', 'offline'), F('D', 'd', 'stopped')], { selfNode: 'H' })],
  ['cloudOnline', () => launchDeviceRows([F('H', 'h'), F('B', 'b', 'offline'), F('C', 'c', 'offline')], { selfNode: 'H', cloudOnline: ['C'] })],
  ['deviceOrder 手動順序', () => launchDeviceRows([F('H', 'h'), F('A', 'a'), F('B', 'b')], { selfNode: 'H', nodeOrder: ['A', 'B'], deviceOrder: ['B', 'A'] })],
  ['hosts 關', () => launchDeviceRows([F('H', 'h'), F('A', 'a')], { selfNode: 'H', hosts: false })],
  ['不是陣列', () => launchDeviceRows(null, { selfNode: 'H' })],
]

const MOBILE = [
  ['不含手機自己', () => launchDevices([F('W', 'a'), F('H', 'b'), F('P', 'phone'), F('C', 'c')], { selfNode: 'P', nodeOrder: ['H', 'W', 'C'], ...ctxM })],
  ['沒給 nodeOrder', () => launchDevices([F('H', 'h'), F('VM', 'vm')], { selfNode: 'P', ...ctxM })],
  ['nodeOrder 含不在名單的', () => launchDevices([F('H', 'h'), F('W', 'w')], { selfNode: 'P', nodeOrder: ['Z', 'W'], ...ctxM })],
  ['通知對話不列', () => launchDevices([F('H', 'h'), noticeFriend({ unread: 0 })], { selfNode: 'P', nodeOrder: ['H', 'notice'], ...ctxM })],
  ['永久移除', () => launchDevices([F('H', 'h'), F('VM', 'vm')], { selfNode: 'P', removed: ['VM'], ...ctxM })],
  ['nodeNames', () => launchDevices([F('H', 'h'), F('W', 'w')], { selfNode: 'P', nodeNames: { H: '家用機改名' }, nodeOrder: ['H'], ...ctxM })],
  ['備援名字缺失走未命名', () => launchDevices([F('H', ''), F('W', undefined), F('G', '  ', 'online', { kind: 'phone' })], { selfNode: 'P', nodeOrder: ['W', 'H'], ...ctxM })],
  ['同一台多個夥伴視窗', () => launchDevices([F('W', '', 'offline', { agent: 'b' }), F('W', '工作機', 'online', { agent: 'c' }), F('H', 'h')], { selfNode: 'P', nodeOrder: ['W'], ...ctxM })],
  ['selfNode 不在名單', () => launchDevices([F('H', 'h'), F('W', 'w')], { selfNode: 'Q', nodeOrder: ['W', 'H'], ...ctxM })],
  ['沒登入', () => launchDevices([F('H', 'h')], { selfNode: 'P', ...ctxM, signedIn: false })],
  ['雲端在線', () => launchDevices([F('H', 'h'), F('W', 'w', 'offline')], { selfNode: 'P', ...ctxM, cloudOnline: ['W'] })],
  ['不是陣列', () => launchDevices(undefined)],
]

const WANT = {"desktop": [[{"key": "H", "label": "家用機"}], [{"key": "H", "label": "H"}, {"key": "W", "label": "工作機"}], [{"key": "W", "label": "工作機"}], [{"key": "H", "label": "家用機"}, {"key": "W", "label": "工作機"}], [{"key": "H", "label": "h"}], [{"key": "H", "label": "h"}, {"key": "G", "label": "g"}], [{"key": "H", "label": "h"}], [{"key": "H", "label": "h"}, {"key": "W", "label": "工作機"}], [{"key": "H", "label": "h"}, {"key": "W", "label": "辦公室"}], [{"key": "H", "label": "H"}, {"key": "W", "label": "W"}, {"key": "G", "label": "   "}], [{"key": "H", "label": "h"}, {"key": "P", "label": "Oppo"}, {"key": "Q", "label": "Q"}], [{"key": "H", "label": "h"}, {"key": "Q", "label": "Q"}], [{"key": "H", "label": "h"}, {"key": "C", "label": "c"}, {"key": "A", "label": "a"}, {"key": "B", "label": "b"}], [{"key": "H", "label": "h"}, {"key": "D", "label": "d"}, {"key": "B", "label": "b"}, {"key": "C", "label": "c"}], [{"key": "H", "label": "h"}, {"key": "C", "label": "c"}, {"key": "B", "label": "b"}], [{"key": "H", "label": "h"}, {"key": "B", "label": "b"}, {"key": "A", "label": "a"}], [{"key": "A", "label": "a"}], [{"key": "H", "label": "H"}]], "mobile": [[{"key": "H", "label": "b", "ok": true, "reason": ""}, {"key": "W", "label": "a", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}, {"key": "C", "label": "c", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}], [{"key": "H", "label": "h", "ok": true, "reason": ""}, {"key": "VM", "label": "vm", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}], [{"key": "W", "label": "w", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}, {"key": "H", "label": "h", "ok": true, "reason": ""}], [{"key": "H", "label": "h", "ok": true, "reason": ""}], [{"key": "H", "label": "h", "ok": true, "reason": ""}], [{"key": "H", "label": "家用機改名", "ok": true, "reason": ""}, {"key": "W", "label": "w", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}], [{"key": "W", "label": "電腦（W）", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}, {"key": "H", "label": "電腦（H）", "ok": true, "reason": ""}, {"key": "G", "label": "手機（G）", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}], [{"key": "W", "label": "電腦（W）", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}, {"key": "H", "label": "h", "ok": true, "reason": ""}], [{"key": "W", "label": "w", "ok": false, "reason": "這台電腦沒有開放遠端開新夥伴，請到電腦的設定打開「允許我的其他設備替這台開新視窗」"}, {"key": "H", "label": "h", "ok": true, "reason": ""}], [{"key": "H", "label": "h", "ok": false, "reason": "要先登入，才能替電腦開新夥伴"}], [{"key": "H", "label": "h", "ok": true, "reason": ""}, {"key": "W", "label": "w", "ok": false, "reason": "雲端代理不能從這裡開夥伴"}], []]}


test('特徵化：電腦 launchDeviceRows 輸出逐字不變', () => {
  DESKTOP.forEach(([name, f], i) => assert.deepEqual(f(), WANT.desktop[i], name))
})

test('特徵化：手機 launchDevices 輸出逐字不變', () => {
  MOBILE.forEach(([name, f], i) => assert.deepEqual(f(), WANT.mobile[i], name))
})

const SRC = rel => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const bodyOf = (src, name) => {
  const i = src.indexOf(`export function ${name}(`)
  const j = src.indexOf('\n}\n', i)
  return src.slice(i, j)
}

test('守門：兩個函式都呼叫同一個共用底層 launchDeviceEntries', () => {
  const desk = bodyOf(SRC('../../ui/lib/partner/partner-launch-ui.mjs'), 'launchDeviceRows')
  const mob = bodyOf(SRC('../../ui/lib/mobile/mobile-launch.mjs'), 'launchDevices')
  assert.ok(desk.includes('launchDeviceEntries('), '電腦版走共用底層')
  assert.ok(mob.includes('launchDeviceEntries('), '手機版走共用底層')
  assert.ok(!/isDeviceRemoved\(/.test(desk) || !desk.includes('for (const f of friends)'), '電腦版不再自刻過濾迴圈')
  assert.ok(!mob.includes('isDeviceRemoved('), '手機版不再自己過濾移除')
  assert.ok(!desk.includes('deviceFriends('), '電腦版不再自己過濾通知')
  assert.ok(!mob.includes('deviceNameOf('), '手機版不再自己取名')
})
