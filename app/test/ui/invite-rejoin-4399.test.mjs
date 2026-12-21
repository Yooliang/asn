import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'

const CODE = 'AbCdEf0123456789_-xyz'

function setup(preview) {
  const calls = [], opened = []
  let refreshed = 0
  const invoke = async (cmd, args) => { calls.push(args.action); return args.action === 'group_invite_preview' ? preview : {} }
  const flow = createGroupFlow({
    api: createGroupApi(invoke), copy: async () => {}, openRoom: id => opened.push(id),
    refreshRooms: async () => { refreshed++ }, getFriends: () => [], getRoom: () => null, logOf: () => [],
  })
  return { flow, calls, opened, refreshed: () => refreshed }
}

test('#4399 再點自己用過的邀請連結：後台回已加入，直接開那個群組，不再問要不要加入', async () => {
  const t = setup({ joined: true, room_id: 'g7', room_name: '案子', kind: 'room' })
  await t.flow.openJoin(CODE)
  assert.deepEqual(t.opened, ['g7'])
  assert.equal(t.refreshed(), 1)
  assert.equal(t.flow.state.view, '')
  assert.deepEqual(t.calls, ['group_invite_preview'], '不打接受邀請')
})

test('#4399 還沒加入的邀請照舊顯示預覽', async () => {
  const t = setup({ kind: 'room', room_name: '案子', inviter_name: '阿明', expires_at: '2026-12-22T00:00:00Z' })
  await t.flow.openJoin(CODE)
  assert.deepEqual(t.opened, [])
  assert.equal(t.flow.state.step, 'preview')
  assert.match(t.flow.state.join.lead, /阿明 邀請你加入群組「案子」/)
})
