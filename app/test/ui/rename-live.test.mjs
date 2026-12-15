// 改設備名就地更新、不重載頁面。
// 從前改名後 location.reload()：因為視窗名在啟動時讀一次，核心／畫面各處都拿著舊值。現在由 applyRename 一次換掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { applyRename, renamedInfo } from '../../ui/lib/partner/rename.mjs'
import { memStore } from '../helpers.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')

test('renamedInfo：舊名進清單最前、新名不留在清單、不重複、不改傳入物件', () => {
  const src = { window_name: 'A', old_names: ['Z', 'B'] }
  assert.deepEqual(renamedInfo(src, 'B'), { window_name: 'B', old_names: ['A', 'Z'] })
  assert.deepEqual(renamedInfo({ window_name: 'A', old_names: ['A'] }, 'C'), { window_name: 'C', old_names: ['A'] })
  assert.deepEqual(renamedInfo({ window_name: 'A' }, 'A'), { window_name: 'A', old_names: [] })
  assert.deepEqual(src, { window_name: 'A', old_names: ['Z', 'B'] })
})

// 後台名單：自己這個視窗改名後，名單上同一個夥伴代號（自己的）換成新名字；別的夥伴照舊。selfName＝名單目前顯示的自己的名字
function mkCore(roster = { selfName: 'T-ASN' }) {
  const SELF_CODE = PID('T', 'T-ASN')
  const list = async () => ({ members: [withCodes({ id: 'T', agents: [{ name: roster.selfName, partner_id: SELF_CODE, status: 'idle' }, { name: '夥伴', status: 'idle' }] })] })
  const transport = { list, inbox: async () => ({ messages: [] }), ack: async () => ({}), send: async () => ({ ok: true, id: 'x' }) }
  return new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', pollMs: 60_000, rosterMs: 60_000 })
}

test('setWindowName：核心換名、舊名進收信別名、通知畫面、名單裡自己的新名那筆被濾掉', async () => {
  const roster = { selfName: 'T-ASN' }
  const core = mkCore(roster)
  await core.refreshRoster()
  assert.ok(core.friends.has(fid('T', '夥伴')), '別的夥伴在名單上')
  assert.ok(!core.friends.has(fid('T', 'T-ASN')), '改名前自己就不在好友裡')
  let states = 0
  core.on('state', () => { states++ })
  roster.selfName = '小希'   // 後台那邊自己的名字也換了（同一個代號）
  core.setWindowName('小希')
  assert.equal(core.windowName, '小希')
  assert.ok(core.aliases.has('T-ASN') && !core.aliases.has('小希'))
  assert.ok(states >= 1)
  assert.equal(core.snapshot().windowName, '小希')
  await new Promise(r => setTimeout(r, 20))
  assert.ok(!core.friends.has(fid('T', '小希')) && !core.friends.has(fid('T', 'T-ASN')), '新名是自己（同一個代號），不能出現在好友裡')
  assert.ok([...core.friends.values()].every(f => f.partnerId !== PID('T', 'T-ASN')), '自己的代號不會變成任何一位好友')
  assert.ok(core.friends.has(fid('T', '夥伴')), '別的夥伴不受影響')
})

test('applyRename：info、核心、暱稱一起換，不需要重載', () => {
  const core = mkCore()
  const info = { window_name: 'T-ASN', old_names: [] }
  const me = { nick: 'T-ASN' }
  assert.equal(applyRename({ info, core, me }, '小希'), '小希')
  assert.deepEqual(info, { window_name: '小希', old_names: ['T-ASN'] })
  assert.equal(me.nick, '小希')
  assert.equal(core.windowName, '小希')
})

test('守門：改名流程不得 location.reload()，且走 applyRename、info 是響應式', () => {
  // 電腦版左上角的名字改成設備改名（device_rename），不再動視窗名
  const desk = jsSource('ui/pages/list/list.js')
  assert.ok(!desk.includes("invoke('set_window_name'") && !/location\.reload/.test(desk.slice(desk.indexOf('async function renameDevice('), desk.indexOf('async function forgetKnown('))))
  assert.match(desk, /followSelfRename\(\{ info, core, me \}, r, /, '電腦：改的是這台，本機視窗名跟上後畫面就地更新')
  const lines = jsSource('ui/pages/list/launch-state.mjs').split(/\r?\n/)
  const i = lines.findIndex(l => l.includes('followSelfRename({ info, core, me }'))
  assert.ok(i >= 0, 'launch-state.mjs 找不到改名後的就地更新')
  assert.ok(!/reload/.test(lines.slice(Math.max(0, i - 1), i + 3).join('\n')), 'launch-state.mjs 改名後不得重載頁面')
  assert.match(jsSource('ui/pages/list/startup-prefs.mjs'), /const info = reactive\(await shellApi\.startupInfo\(\)\)/, 'startup-prefs.mjs 的 info 要是響應式')
})
