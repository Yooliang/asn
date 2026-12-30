import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { NOTICE_ID, noticeGoRows } from '../../ui/lib/notice/notice.mjs'
import { chatStateIn } from '../../ui/lib/notice/ask-box.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const PI = 'p_' + '5'.repeat(20)
let seq = 0
const note = about => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, from_node: 'A', from_agent: 'ASN 通知', kind: 'notice:waiting_login',
  body: '家用機：「小派」在 pi 裡的 Anthropic 登入失效，請到它的視窗輸入 /login 重新登入。', to_agent: NAME, trust: 'member', created_at: new Date(Date.UTC(2026, 11, 30, 0, seq)).toISOString(), ...(about ? { about_partner_id: about } : {}),
})
async function logOf(msgs) {
  const members = [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'A', agents: [] }]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  try { await core.start(); return [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
}
const friendsOf = (...agents) => buildFriends([{ id: 'A', agents }], { selfNode: 'T', selfName: NAME })
const pi = status => ({ name: '小派', partner_id: PI, engine: 'pi', model: 'anthropic/m-1', status, cwd_label: 'demo' })
const goes = (log, agents, claude) => noticeGoRows(log, { loginLost: () => claude, chatState: chatStateIn(friendsOf(...agents)) }).map(r => [r.go.page, r.go.label, r.go.friendId ?? r.go.node])

test('#594 pi 登入失效的通知帶去那位的對話：看那位 pi 夥伴好了沒，不看那台的 Claude', async () => {
  const log = await logOf([note(PI)])
  assert.deepEqual(goes(log, [pi('login-required')], false), [['chat', '前往對話', `A/${PI}`]], 'Claude 好好的，pi 還是要登入')
  assert.deepEqual(goes(log, [pi('idle')], true), [], 'pi 好了就收掉，不管 Claude')
  assert.deepEqual(goes(log, [pi('offline')], false), [['chat', '前往對話', `A/${PI}`]], '離線看不出好了沒')
  assert.deepEqual(goes(log, [], undefined), [], '那位已經不在了')
})

test('#594 沒寫是哪一位的登入通知照舊看那台的 Claude', async () => {
  const log = await logOf([note('')])
  assert.deepEqual(goes(log, [pi('idle')], true), [['acct', '去重新登入', 'A']])
  assert.deepEqual(goes(log, [pi('login-required')], false), [])
})

test('#594 同一台的 Claude 和 pi 都要登入：兩則各有一顆按鈕', async () => {
  const log = await logOf([note(''), note(PI)])
  assert.equal(goes(log, [pi('login-required')], true).length, 2)
})
