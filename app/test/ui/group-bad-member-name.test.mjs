// #3073 帶夥伴失敗要講得出是哪一位。後台 bad_member 帶 scope（成員鍵），用戶端 relay/client.rs 組成「動作 HTTP 400 bad_member:成員鍵」。
// 畫面拿成員鍵對回正在挑的那份清單上的名字；清單由真路徑建出來（後台名單形狀 → buildFriends → aiChoices）。
// 拿掉修正會紅：groupErrorText 不認 scope → 只剩「這位夥伴」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi, groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { PID } from '../fake-relay.mjs'

const agent = (node, name, status = 'idle') => ({ name, status, engine: 'claude', partner_id: PID(node, name) })
const friends = buildFriends([
  { id: 'H', name: '家用機', agents: [agent('H', '財務'), agent('H', 'not_found')], offline_agents: [{ ...agent('H', '審稿', 'offline'), online: false }] },
  { id: 'W', name: '工作機', agents: [agent('W', '財務')] },
], { selfNode: 'ME', selfName: 'ME-ASN' })
const GENERIC = '這位夥伴不在你的名單裡，帶不進來。'
const fail = (action, key) => `${action} HTTP 400 bad_member:${key}`

function setup(error) {
  const invoke = async () => { throw new Error(error) }
  return createGroupFlow({
    api: createGroupApi(invoke), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
    getFriends: () => friends, getRoom: () => ({ id: 'g1', name: '財務小組', members: [] }), logOf: () => [],
  })
}

test('#3073 建立群組勾了好幾位、其中一位不合格：說出是哪一位，不露節點與成員鍵', async () => {
  const flow = setup(fail('group_create', 'H~審稿'))
  flow.openCreate(); flow.state.name = '財務小組'; flow.togglePick('H~財務'); flow.togglePick('H~審稿')
  await flow.submitCreate()
  assert.equal(flow.state.error, '「審稿」不在你的名單裡，帶不進來。')
  assert.equal(flow.state.view, 'create')
})

test('#3073 帶進來：同名的兩位用設備名分開', async () => {
  const flow = setup(fail('group_ai_add', 'W~財務'))
  flow.openManage('g1'); await flow.addAi('W~財務')
  assert.equal(flow.state.error, '「財務」（工作機）不在你的名單裡，帶不進來。')
})

test('#3073 名字像錯誤代碼、清單上沒有、舊後台沒帶是哪一位', () => {
  assert.equal(groupErrorText(fail('group_ai_add', 'H~not_found')), '「not_found」不在你的名單裡，帶不進來。', '不能被名字裡的代碼帶走')
  assert.equal(groupErrorText(fail('group_create', 'k3j9x2~forbidden helper')), '「forbidden helper」不在你的名單裡，帶不進來。')
  assert.equal(groupErrorText('group_ai_add HTTP 400 bad_member'), GENERIC)
  assert.ok(!groupErrorText(fail('group_create', 'k3j9x2~審稿')).includes('k3j9x2'))
})
