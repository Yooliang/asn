// #3083：「在等你選」的通知跳回那位夥伴的對話。資料從真的收信（core）一路進通知對話。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { NOTICE_CHAT_LEAD, NOTICE_ID, NOTICE_SCREEN_LABEL, noticeChatBody, noticeFriend, noticeGoRows, noticeRows } from '../../ui/lib/notice/notice.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { chatStateIn } from '../../ui/lib/notice/ask-box.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { memStore } from '../helpers.mjs'
import { assertNoEl } from '../helpers/render.mjs'

const NAME = 'T-ASN'
const P1 = 'p_' + '1'.repeat(20)
const P2 = 'p_' + '2'.repeat(20)
const SCREEN = ' Do you want to proceed?\n ❯ 1. Yes\n   2. No'
const waiting = STUCK_SCREENS.find(s => s.code === 'permission').label
let seq = 0
const note = (topic, about, body = 'A：夥伴「甲」在等你確認\n已經等超過 2 分鐘。') => ({
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, from_node: 'A', from_agent: 'ASN 通知', kind: `notice:${topic}`,
  body, to_agent: NAME, trust: 'member', created_at: new Date(Date.UTC(2026, 11, 8, 0, seq)).toISOString(), ...(about ? { about_partner_id: about } : {}),
})
async function logOf(msgs) {
  const members = [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'A', agents: [] }]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  try { await core.start(); return [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
}
const friend = (partnerId, over = {}) => ({ id: `A/${partnerId}`, node: 'A', partnerId, onRoster: true, status: 'online', psm: waiting, ...over })
const go = rows => rows.map(r => r.go?.friendId ?? null)

test('帶了夥伴代號的等待通知出「前往對話」，指到那位；名單上找不到、沒帶代號、別的種類都沒有', async () => {
  const log = await logOf([note('waiting', P1), note('account_stuck', P2), note('waiting', ''), note('account_continued', P1), note('waiting', 'p_nope')])
  const rows = noticeRows(log, { chatState: chatStateIn([friend(P1), friend(P2)]) })
  assert.deepEqual(go(rows), [null, null, null, `A/${P2}`, `A/${P1}`])
  assert.equal(rows.at(-1).go.label, '前往對話')
  assert.deepEqual(go(noticeRows(log, { chatState: chatStateIn([friend(P2)]) })).filter(Boolean), [`A/${P2}`], '名單上沒有那一位就不出')
})

test('手機底部那列：同一台的兩位各自一列；名單明確看得出沒在等才收掉，離線、還沒回報照列', async () => {
  const log = await logOf([note('waiting', P1), note('waiting', P2), note('waiting', P1)])
  const rows = friends => go(noticeGoRows(log, { chatState: chatStateIn(friends) }))
  assert.deepEqual(rows([friend(P1), friend(P2)]), [`A/${P1}`, `A/${P2}`])
  assert.deepEqual(rows([friend(P1, { psm: '' }), friend(P2)]), [`A/${P2}`])
  assert.deepEqual(rows([friend(P1, { psm: '', status: 'offline' }), friend(P2, { psm: '', onRoster: false })]), [`A/${P1}`, `A/${P2}`])
})

test('名單實際組出來的夥伴：只有閒置或忙碌又沒有在等的畫面字才收；「等你回應」讀不到畫面字也照列', async () => {
  const log = await logOf([note('waiting', P1)])
  const listed = (status, detail) => {
    const members = [{ id: 'A', agents: [{ name: '甲', partner_id: P1, status, cwd_label: 'demo', ...(detail ? { detail } : {}) }] }]
    return go(noticeGoRows(log, { chatState: chatStateIn(buildFriends(members, { selfNode: 'T', selfName: NAME })) })).includes(`A/${P1}`)
  }
  for (const [status, detail] of [['waiting', '等你回答'], ['waiting', ''], ['waiting', waiting], ['idle', waiting], ['login-required', ''], ['quota', '']]) {
    assert.equal(listed(status, detail), true, `${status}／${detail}`)
  }
  for (const [status, detail] of [['idle', ''], ['busy', ''], ['busy', '背景工作中']]) assert.equal(listed(status, detail), false, `${status}／${detail}`)
})

test('通知對話（手機通知頁、分開的通知視窗）：引導句在內文、終端畫面收在「看當時畫面」裡', async () => {
  const body = `A：夥伴「甲」卡在確認框超過 5 分鐘\n${SCREEN}`
  for (const about of [P1, undefined]) {
    const m = await mountPane(backend(), [], { phone: true, log: [{ k: 'them', id: 'n1', t: 1, kind: 'notice:waiting', text: body, about }] })
    try {
      P.friend = noticeFriend()
      await settle(m)
      const first = m.find('.m-body'), fold = m.find('details.m-screen-fold')
      if (!about) {
        assert.ok(!fold, '沒帶代號的舊通知照舊')
        assert.equal(first.querySelector('pre.md-code').textContent, SCREEN)
        continue
      }
      assert.ok(first.textContent.includes(NOTICE_CHAT_LEAD))
      assertNoEl(first, 'pre')
      assert.equal(fold.getAttribute('open'), null, '預設收著')
      assert.equal(fold.querySelector('summary').textContent, NOTICE_SCREEN_LABEL)
      assert.equal(fold.querySelector('pre.md-code').textContent, SCREEN)
    } finally { m.unmount() }
  }
})

test('接線：兩頁的「前往對話」都開那一位；電腦詳情用同一份內文分法', () => {
  assert.match(jsSource('ui/pages/m/use-peers-settings.mjs'), /go\?\.page === 'chat'\) askBeforeLeave\(null, \(\) => openChat\(go\.friendId\)\)/)
  assert.match(jsSource('ui/pages/m/m.js'), /usePeersSettings\(\{[^}]*openChat[^}]*\}\)/)
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /go\?\.page === 'chat'\) return openChat\(go\.friendId\)/)
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /noticeRows\([^\n]*chatState: chatStateIn\(friends\.value\) \}\)/)
  const html = jsSource('ui/pages/list/list.html')
  assert.match(html, /<template v-if="noticeSelRow\.chat">[\s\S]*?\{\{ NOTICE_CHAT_LEAD \}\}/)
  assert.match(html, /<details class="m-screen-fold" v-if="noticeSelRow\.chat && noticeSelRow\.chat\.screen"><summary>\{\{ NOTICE_SCREEN_LABEL \}\}<\/summary>/)
})

test('內文怎麼分：有終端畫面的收起來，沒有的照原樣；不是這種通知回 null', async () => {
  const [stuck, plain, other] = await logOf([note('waiting', P1, `A：夥伴「甲」卡在確認框超過 5 分鐘\n${SCREEN}`), note('waiting', P1), note('waiting', '', `A：夥伴「甲」卡在確認框超過 5 分鐘\n${SCREEN}`)])
  assert.deepEqual(noticeChatBody(stuck), { title: 'A：夥伴「甲」卡在確認框超過 5 分鐘', rest: '', screen: SCREEN })
  assert.deepEqual(noticeChatBody(plain), { title: 'A：夥伴「甲」在等你確認', rest: '已經等超過 2 分鐘。', screen: '' })
  assert.equal(noticeChatBody(other), null)
  assert.equal(NOTICE_CHAT_LEAD, '請到它的對話查看並選擇。')
})
