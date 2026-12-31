import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { NOTICE_ID, noticeGoRows } from '../../ui/lib/notice/notice.mjs'
import { chatStateIn } from '../../ui/lib/notice/ask-box.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const WHO = 'p_' + '5'.repeat(20)
let seq = 0
const note = about => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, from_node: 'A', from_agent: 'ASN 通知', kind: 'notice:waiting_login',
  body: '家用機：「小吉」等 2 位夥伴用的 Codex 登入失效，請到那台電腦打開終端機，執行 codex login 重新登入。', to_agent: NAME, trust: 'member', created_at: new Date(Date.UTC(2026, 11, 30, 0, seq)).toISOString(), ...(about ? { about_partner_id: about } : {}),
})
async function logOf(msgs) {
  const members = [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'A', agents: [] }]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  try { await core.start(); return [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
}
const friendsOf = (...agents) => buildFriends([{ id: 'A', agents }], { selfNode: 'T', selfName: NAME })
const codex = status => ({ name: '小吉', partner_id: WHO, engine: 'codex', status, cwd_label: 'demo' })
const goes = (log, agents, claude) => noticeGoRows(log, { loginLost: () => claude, chatState: chatStateIn(friendsOf(...agents)) }).map(r => [r.go.page, r.go.label, r.go.friendId ?? r.go.node])

test('#9185 共用登入失效的通知帶去那位的對話：看那位好了沒，不看那台的 Claude', async () => {
  const log = await logOf([note(WHO)])
  assert.deepEqual(goes(log, [codex('login-required')], false), [['chat', '前往對話', `A/${WHO}`]])
  assert.deepEqual(goes(log, [codex('idle')], true), [])
})
