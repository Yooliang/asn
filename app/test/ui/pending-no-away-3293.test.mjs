import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { statusGroupOf } from '../../ui/lib/roster/activity.mjs'
import { statusNote } from '../../ui/lib/roster/tabs.mjs'
import { withCodes } from '../fake-relay.mjs'

test('#3293 待處理的夥伴名字旁不寫（暫離），要回什麼仍在第二行；忙碌、要重新登入照寫', () => {
  const friends = buildFriends([withCodes({ id: 'H', agents: [
    { name: 'H-甲', status: 'waiting', cwd_label: 'proj', detail: '等你回答' },
    { name: 'H-乙', status: 'busy', cwd_label: 'proj' },
  ] })], { selfNode: 'X', selfName: 'X-ASN' })
  const [waiting, busy] = friends
  assert.equal(statusGroupOf(waiting), 'pending')
  assert.equal(statusNote(waiting.status), '')
  assert.equal(waiting.psm, 'proj・等你回答')
  assert.equal(statusNote(busy.status), '(忙碌)')
  assert.equal(statusNote('login-required'), '(要重新登入)')
  assert.equal(statusNote('awaiting'), '(等你按確認)')
})
