// #2690：①卡框通知的終端畫面原樣顯示（手機的通知分頁是對話區、電腦是詳情頁），②額度恢復了，手機底部那一列跟著收。
// 畫面段照電腦端 app/src-tauri/src/launch/stuck_prompt.rs 擷取的樣子（超過 100 字的行截掉加「…」），標題行照後台 asn_relay_waiting_notice 組的格式；
// 另用 src-tauri/tests/fixtures/term-screens 的真確認框畫面驗認得出來。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { claudeQuotaOutFromRoster } from '../../ui/lib/account/account-roster.mjs'
import { NOTICE_ID, noticeFriend, noticeGoRows, noticeLines, noticeRows, noticeScreen } from '../../ui/lib/notice/notice.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const TITLE = '工作機：夥伴「asn雯」卡在確認框超過 5 分鐘'
const SCREEN = [
  `${'─'.repeat(100)}…`,
  ' Bash command',
  '   rm -rf build',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. No',
  '-----',
  ' Esc to cancel',
].join('\n')
const STUCK = `${TITLE}\n${SCREEN}`
const QUOTA = '工作機：Claude 額度用完\n收發室約 17:00（台北）重置；扣住 3 封，重置後自動轉交。'

async function bodyOf(text, friend) {
  const m = await mountPane(backend(), [], { phone: true, log: [{ k: 'them', id: 'n1', t: 1, kind: 'notice:waiting', text }] })
  if (friend) { P.friend = friend; await settle(m) }
  return { m, body: m.find('.m-body') }
}

test('#2690 通知對話裡的確認框畫面原樣顯示：第二個選項仍是 2.、橫線不變分隔線（拿掉本張會紅）', async () => {
  const { m, body } = await bodyOf(STUCK, noticeFriend())
  try {
    const pre = body.querySelector('pre.md-code')
    assert.ok(pre, '畫面段是等寬區塊')
    assert.equal(pre.textContent, SCREEN, '一字不差，行首空白也在')
    assert.equal(body.querySelector('ol'), null, '選項沒被當成清單重新編號')
    assert.equal(body.querySelector('hr'), null, '橫線沒變分隔線')
    assert.ok(body.textContent.startsWith(TITLE) && !pre.textContent.includes(TITLE), '標題在區塊外面')
  } finally { m.unmount() }
})

// 照電腦端的擷取範圍切真畫面：提示字樣往上 9 行、共 15 行、每行最多 100 字
const excerptOf = file => {
  const lines = fs.readFileSync(new URL(`../../src-tauri/tests/fixtures/term-screens/${file}`, import.meta.url), 'utf8').split(/\r?\n/)
  const start = Math.max(0, lines.findLastIndex(l => l.trim().startsWith('Do you want to proceed')) - 9)
  return lines.slice(start, start + 15).map(l => { const c = [...l.trimEnd()]; return c.length > 100 ? `${c.slice(0, 100).join('')}…` : c.join('') }).join('\n').trimEnd()
}

test('#2690 真的確認框畫面都認得出來', () => {
  for (const file of ['claude-permission-bash.txt', 'claude-permission-long-bash.txt', 'claude-permission-scrolled-more-lines.txt']) {
    const excerpt = excerptOf(file)
    assert.ok(excerpt.includes('Do you want to proceed?'), file)
    assert.equal(noticeScreen(`${TITLE}\n${excerpt}`)?.screen, excerpt.replace(/^(?:[ \t]*\n)+/, ''), file)
  }
})

test('#2690 寄的那一端收的畫面這裡都認：› 游標、行首有框線；顯示的仍是原樣', () => {
  for (const screen of [
    ' Do you want to proceed?\n › 1. Yes\n   2. No',
    '│ Do you want to proceed?  │\n│ ❯ 1. Yes                 │\n│   2. No                  │',
  ]) assert.equal(noticeScreen(`${TITLE}\n${screen}`)?.screen, screen)
})

test('#2690 通知清單那一列的摘要跳過整行橫線（含截過、行尾是「…」的）（拿掉本張會紅）', () => {
  assert.equal(noticeRows([{ k: 'them', id: 'n1', t: 1, kind: 'notice:waiting', text: STUCK }])[0].summary, 'Bash command')
  for (const file of ['claude-permission-bash.txt', 'claude-permission-long-bash.txt', 'claude-permission-scrolled-more-lines.txt']) {
    assert.doesNotMatch(noticeLines(`${TITLE}\n${excerptOf(file)}`).summary, /^[─╌]/, file)
  }
  assert.equal(noticeLines(`${TITLE}\n${'╌'.repeat(80)}\n${'─'.repeat(40)}\n內容`).summary, '內容')
  assert.equal(noticeLines(`${TITLE}\n- 一項`).summary, '- 一項', '不是整行橫線的照舊')
})

test('#2690 只套在系統通知：夥伴的一般訊息照舊排版', async () => {
  const { m, body } = await bodyOf(STUCK)
  try {
    assert.equal(body.querySelector('pre'), null)
    assert.ok(body.querySelector('ol'), '一般訊息照 Markdown 排')
  } finally { m.unmount() }
})

test('#2690 沒有編號選單的通知不當成畫面；畫面裡有反引號也包得住', async () => {
  assert.equal(noticeScreen(QUOTA), null)
  assert.equal(noticeScreen('工作機：夥伴「demo」在等你回答\n已經等超過 2 分鐘。\n要用 1. 還是 2. 方案？'), null)
  assert.equal(noticeScreen(''), null)
  const tricky = `${TITLE}\n\`\`\`\n ❯ 1. Yes\n   2. No`
  const { m, body } = await bodyOf(tricky, noticeFriend())
  try { assert.equal(body.querySelector('pre.md-code').textContent, '```\n ❯ 1. Yes\n   2. No') } finally { m.unmount() }
})

test('#2690 電腦的通知詳情頁用同一份判斷', () => {
  const [row] = noticeRows([{ k: 'them', id: 'n1', t: 1, kind: 'notice:waiting', text: STUCK }])
  assert.equal(row.screen, SCREEN)
  assert.equal(noticeRows([{ k: 'them', id: 'n2', t: 1, kind: 'notice:quota', text: QUOTA }])[0].screen, '')
  const html = jsSource('ui/pages/list/list.html')
  assert.match(html, /v-if="noticeSelRow\.screen"><pre class="md-code"><code>\{\{ noticeSelRow\.screen \}\}<\/code><\/pre>/)
  assert.match(html, /<div class="nt-body" v-else-if="noticeSelRow\.rest">/)
})

// ---------- 額度恢復 ----------
const NOW = Date.parse('2026-12-08T09:00:00Z')
const MIN = 60_000
const SENT = NOW - 60 * MIN   // 通知寄出的時間
const iso = t => new Date(t).toISOString()
const win = (name, left, readAt, resetsAt) => ({ name, left_pct: left, read_at: iso(readAt), resets_at: iso(resetsAt), read_node: 'A' })
const rosterWith = (windows, { current = true } = {}) => ({ now: iso(NOW), accounts: [{ vendor: 'claude', account: 'a@example.test', plan: 'max', windows, nodes: [{ node: 'A', current, reported_at: iso(NOW) }] }] })
const out = (windows, opt) => claudeQuotaOutFromRoster(rosterWith(windows, opt), 'A', { since: SENT, now: NOW })
const LATER = NOW + 120 * MIN

test('#2690 那台的 Claude 額度：還用完／已恢復／不知道', () => {
  assert.equal(out([win('five_hour', 0, NOW - MIN, LATER), win('weekly', 40, NOW - MIN, LATER)]), true)
  assert.equal(out([win('five_hour', 80, NOW - MIN, LATER), win('weekly', 40, NOW - MIN, LATER)]), false, '通知之後讀到有額度')
  assert.equal(out([win('five_hour', 3, SENT - MIN, SENT + 10 * MIN), win('weekly', 40, NOW - MIN, LATER)]), false, '那一窗在通知之後重置了')
  assert.equal(out([win('five_hour', 3, SENT - MIN, LATER), win('weekly', 40, SENT - MIN, LATER)]), undefined, '通知之後沒有新讀數')
  assert.equal(out([win('five_hour', 80, NOW - MIN, LATER), win('weekly', 2, SENT - MIN, LATER)]), undefined, '有一窗還是通知前的數字')
  const noReset = left => ({ name: 'five_hour', left_pct: left, read_at: iso(NOW - MIN), resets_at: null, read_node: 'A' })   // 後台收得下沒有重置時間的窗
  assert.equal(out([noReset(0), win('weekly', 40, NOW - MIN, LATER)]), undefined, '0% 但沒給重置時間，不能當成已恢復')
  assert.equal(out([noReset(80), win('weekly', 40, NOW - MIN, LATER)]), false, '沒給重置時間但還有額度，照常算恢復')
  assert.equal(out([]), undefined, '沒有額度資料')
  assert.equal(out([win('five_hour', 80, NOW - MIN, LATER)], { current: false }), undefined, '不是那台正在用的帳號')
  assert.equal(claudeQuotaOutFromRoster(null, 'A', { since: SENT, now: NOW }), undefined)
  assert.equal(claudeQuotaOutFromRoster(rosterWith([win('five_hour', 80, NOW - MIN, LATER)]), 'B', { since: SENT, now: NOW }), undefined)
})

const NAME = 'T-ASN'
async function logOf(msgs) {
  const members = [{ id: 'T', agents: [{ name: NAME, status: 'idle' }] }, { id: 'A', agents: [{ name: 'A-政策', status: 'idle' }] }]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  try { await core.start(); return [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
}

test('#2690 額度恢復了，底部那一列就收；還用完或不知道照舊（拿掉本張會紅）', async () => {
  const log = await logOf([{ id: '00000000-0000-4000-8000-000000002690', from_node: 'A', from_agent: 'A-政策', kind: 'notice:quota', body: QUOTA, to_agent: NAME, trust: 'member', created_at: iso(SENT) }])
  const asked = []
  const rows = answer => noticeGoRows(log, { now: NOW, quotaOut: (node, since) => { asked.push([node, since]); return answer } })
  assert.equal(rows(false).length, 0, '已恢復不列')
  assert.deepEqual(asked, [['A', SENT]], '問的是那一台、帶通知的時間')
  assert.equal(rows(true).length, 1)
  assert.equal(rows(undefined).length, 1)
  assert.equal(noticeGoRows(log, { now: SENT + 25 * 60 * MIN, quotaOut: () => undefined }).length, 0, '不知道的照舊 24 小時')
  const page = jsSource('ui/pages/m/use-peers-settings.mjs')
  assert.match(page, /quotaOut: \(node, since\) => claudeQuotaOutFromRoster\(acctRoster\.value, node, \{ since \}\)/, '手機接上帳號列表')
})
