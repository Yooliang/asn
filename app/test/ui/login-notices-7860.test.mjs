import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { loginNotices } from '../../ui/lib/notice/login-notices.mjs'
import { withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const office = (n, online) => [{ id: 'W', agents: Array.from({ length: n }, (_, i) => ({ name: `夥伴${i}`, status: 'idle', online, cwd_label: 'd' })) }].map(withCodes)

async function comeOn(n) {
  let members = office(n, true)
  const transport = { list: async () => ({ members }), inbox: async () => ({ messages: [] }), ack: async () => ({}) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const notes = []
  core.on('notify', x => notes.push(x))
  await core.refreshRoster()
  members = office(n, false)
  await core.refreshRoster()
  members = office(n, true)
  await core.refreshRoster()
  await new Promise(resolve => setImmediate(resolve))
  return notes.filter(x => x.kind === 'login')
}

test('#7860 一台電腦剛開機，上面的夥伴同時登入：只跳一則、只響一聲，寫得出還有幾位', async () => {
  const notes = await comeOn(30)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].sound, 'login')
  assert.equal(notes[0].friend.nick, '夥伴0')
  assert.equal(notes[0].line, '和另外 29 位夥伴已經登入')
})

test('#7860 三位以內照舊一位一則', async () => {
  const notes = await comeOn(3)
  assert.deepEqual(notes.map(n => [n.friend.nick, n.line]), [['夥伴0', '已經登入'], ['夥伴1', '已經登入'], ['夥伴2', '已經登入']])
  assert.equal((await comeOn(4)).length, 1)
  assert.deepEqual(loginNotices([]), [])
})
