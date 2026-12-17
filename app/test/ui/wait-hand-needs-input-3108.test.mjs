import test from 'node:test'
import assert from 'node:assert/strict'
import { boxView, chatStateIn, waitTone } from '../../ui/lib/notice/ask-box.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { overlayLocal } from '../../ui/lib/partner/local-status.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { memStore } from '../helpers.mjs'
import { PID, fid } from '../fake-relay.mjs'

const label = code => STUCK_SCREENS.find(s => s.code === code).label
const agent = o => ({ name: 'demo', partner_id: PID('Q', 'demo'), status: 'waiting', cwd_label: 'ops', ...o })
const members = (o, key = 'agents') => [{ id: 'Q', name: '辦公室', [key]: [agent(o)] }]
const friendOf = (o, key) => buildFriends(members(o, key), { selfNode: 'T', selfName: 'T-ASN' })[0]

test('#3108 名單只回報在等人、沒有畫面字：出手，框是開終端或請到那台', () => {
  const f = friendOf({})
  assert.equal(f.status, 'away')
  assert.equal(waitTone(f), 'normal')
  assert.equal(boxView({ friend: f, canOpen: true }).mode, 'open')
  const away = boxView({ friend: f, canOpen: false })
  assert.equal(away.mode, 'away')
  assert.equal(away.away, '請到「辦公室」選擇')
  assert.equal(chatStateIn([f])(f.id), true)
})

test('#3867 需要登入的名單出手、額度用完不出手，框照舊等請求才出', () => {
  const login = friendOf({ detail: label('login') })
  assert.equal(waitTone(login), 'normal', '停在登入，名單舉手')
  assert.equal(boxView({ friend: login, canOpen: true }), null, '沒有請求就不出框，登入框照請求出')
  const limit = friendOf({ detail: label('usage_limit') })
  assert.equal(waitTone(limit), '', '額度用完不是要人動手')
  assert.equal(boxView({ friend: limit, canOpen: true }), null)
  assert.notEqual(waitTone(friendOf({ detail: label('usage_menu') })), '', '額度用完但要人選的照樣出手')
  assert.equal(waitTone(friendOf({ detail: '等你回答' })), 'normal', '外掛的說明')
})

test('#3108 暫停、暫離、閒置、忙碌、離線不出手，欄位明寫 false', () => {
  const quiet = ['paused', 'away', 'blocked', 'idle', 'busy', undefined].map(status => friendOf({ status }))
  for (const f of [...quiet, friendOf({ online: false }), friendOf({}, 'offline_agents')]) {
    assert.equal(f.needsInput, false)
    assert.equal(waitTone(f), '')
  }
})

test('#3108 下一輪名單不再等，手收掉', async t => {
  let status = 'waiting'
  const transport = { list: async () => ({ members: members({ status }) }), inbox: async () => ({ messages: [] }), ack: async () => ({}) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN' })
  t.after(() => core.stop())
  await core.start()
  const get = () => core.snapshot().friends.find(f => f.id === fid('Q', 'demo'))
  assert.equal(waitTone(get()), 'normal')
  status = 'idle'
  await core.refreshRoster()
  assert.equal(waitTone(get()), '')
})

test('#3108 本機現讀同一套：畫面狀態沒變也要出手、等完收掉、需要登入也出手', () => {
  const id = fid('T', '甲')
  const base = new Map([[id, { id, node: 'T', partnerId: PID('T', '甲'), agent: '甲', nick: '甲', status: 'away', psm: '', contextPct: null }]])
  const local = o => [{ name: '甲', partner_id: PID('T', '甲'), ...o }]
  const waiting = overlayLocal(base, 'T', local({ status: 'waiting' }))
  assert.ok(waiting, '同樣是暫離、只有在不在等人不同，也要更新')
  assert.equal(waitTone(waiting.get(id)), 'normal')
  assert.equal(waitTone(overlayLocal(waiting, 'T', local({ status: 'idle' })).get(id)), '')
  assert.equal(waitTone(overlayLocal(base, 'T', local({ status: 'waiting', detail: label('login') })).get(id)), 'normal')
})
