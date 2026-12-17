import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_FIX, LABEL_VERIFY, ghTool, mergedComment, pendingDeviceRemainder, planVerify, relabelTimes, runEvent, verifyState } from '../../../.github/scripts/issue-status.mjs'
import { fetchIssues, formatVerifyColumn, verifyRows } from '../../../.github/scripts/verify-board.mjs'
import { everyoneActive } from '../helpers/verify-activity.mjs'

const real = JSON.parse(fs.readFileSync(new URL('../fixtures/issue-status/relabel-4789.json', import.meta.url), 'utf8'))
const until = (rows, iso) => rows.filter(r => r.created_at < iso)
const open = labels => ({ number: 4789, state: 'open', labels: labels.map(name => ({ name })) })
const ROSTER = ['佩', '米粒', '芋圓', '雪', '雯']
const BUSY = { '雯': 9, '佩': 0, '米粒': 0, '芋圓': 0 }
const AFTER_RELABEL = '2026-12-17T02:30:00Z'
const comments = until(real.comments, AFTER_RELABEL)
const labelEvents = until(real.labelEvents, AFTER_RELABEL)
const NOW = Date.parse(AFTER_RELABEL)
const relabelIssue = open(['bug', '領取-雪', LABEL_VERIFY])
const swapSecond = events => {
  const i = events.findIndex(e => e.created_at === '2026-12-17T02:16:41Z')
  return [...events.slice(0, i), events[i + 1], events[i], ...events.slice(i + 2)]
}
const asMachine = events => events.map(e => e.created_at === '2026-12-17T02:16:41Z' ? { ...e, actor: { login: 'github-actions[bot]' } } : e)
const ev = (event, name, created_at, login = 'cwen0708') => ({ event, label: { name }, actor: { login }, created_at })
const say = (body, created_at, login = 'cwen0708') => ({ body, created_at, user: { login, type: 'User' } })

test('#4865 #4789 真資料：雯沒過、asn真 同一秒拿待修掛等驗收，改回那一刻算重設，舊結果不算', () => {
  assert.deepEqual(relabelTimes(labelEvents), [Date.parse('2026-12-17T02:16:41Z')])
  const state = verifyState(comments, labelEvents)
  assert.equal(state.assigned, null)
  assert.equal(state.result, null)
  assert.deepEqual(state.relabeled, { at: Date.parse('2026-12-17T02:16:41Z'), previous: '雯' })
  const before = verifyState(comments)
  assert.equal(before.assigned.who, '雯', '沒讀標籤事件時，舊指定和舊結果還在')
  assert.ok(before.result)
})

test('#4865 #4789 真資料：改回後下一輪就指定原驗收人雯，手上單再多也優先，留言講明視同重新進等驗收', () => {
  const plan = planVerify({ issue: relabelIssue, comments, labelEvents, roster: ROSTER, workload: BUSY, now: NOW })
  assert.equal(plan.action, 'assign')
  assert.equal(plan.who, '雯')
  assert.equal(plan.previous, null, '不是接替，留言不寫「接替…6 小時」')
  assert.deepEqual(plan.authors, ['雪'])
  assert.match(plan.notice, /由「狀態-待修」改回「狀態-等驗收」，視同重新進等驗收，先前的驗收結果不算，原驗收人優先。/)
  assert.equal(planVerify({ issue: relabelIssue, comments, roster: ROSTER, workload: BUSY, now: NOW }), null, '只看留言時追不到這張')
})

test('#4865 同一秒先掛等驗收、後拿待修也認得', () => {
  const swapped = swapSecond(labelEvents)
  assert.equal(swapped.at(-2).event, 'labeled')
  assert.deepEqual(relabelTimes(swapped), relabelTimes(labelEvents))
  assert.equal(planVerify({ issue: relabelIssue, comments, labelEvents: swapped, roster: ROSTER, workload: BUSY, now: NOW }).who, '雯')
})

test('#4865 第一次掛等驗收不算改回；機器自己換的標籤（合併那條路）也不算，合併照舊不偏好原驗收人', () => {
  assert.deepEqual(relabelTimes(until(real.labelEvents, '2026-12-17T00:20:00Z')), [])
  const machine = asMachine(labelEvents)
  assert.deepEqual(relabelTimes(machine), [])
  const merged = [...comments, { ...say(mergedComment({ pr: 4820, sha: 'de07467e4abcdef0', milestone: '0.3' }), '2026-12-17T02:16:42Z', 'github-actions[bot]'), user: { login: 'github-actions[bot]', type: 'Bot' } }]
  const plan = planVerify({ issue: relabelIssue, comments: merged, labelEvents: machine, roster: ROSTER, workload: BUSY, now: NOW })
  assert.equal(plan.action, 'assign')
  assert.notEqual(plan.who, '雯')
  assert.equal(plan.notice, undefined)
  const both = planVerify({ issue: relabelIssue, comments: merged, labelEvents, roster: ROSTER, workload: BUSY, now: NOW })
  assert.equal(both.notice, undefined, '合進主線留言在改回之後，以合併為準')
})

test('#4865 原驗收人不能用就照常挑，留言說明原因；沒有原驗收人就只講視同重新進等驗收', () => {
  const gone = planVerify({ issue: relabelIssue, comments, labelEvents, roster: ROSTER, workload: BUSY, now: NOW, unavailable: ['雯'] })
  assert.equal(gone.action, 'assign')
  assert.notEqual(gone.who, '雯')
  assert.match(gone.notice, /原驗收人 雯 目前不在驗收人可用名單，照常改挑。/)
  const left = planVerify({ issue: relabelIssue, comments, labelEvents, roster: ['佩', '米粒', '芋圓', '雪'], workload: BUSY, now: NOW })
  assert.match(left.notice, /原驗收人 雯 不在驗收人名單（沒有領取標籤），照常改挑。/)
  const fresh = planVerify({ issue: relabelIssue, comments: [], labelEvents, roster: ROSTER, workload: BUSY, now: NOW })
  assert.match(fresh.notice, /視同重新進等驗收，先前的驗收結果不算。$/)
  const noAuthor = planVerify({ issue: open([LABEL_VERIFY]), comments: [], labelEvents, roster: ROSTER, workload: BUSY, now: NOW })
  assert.equal(noAuthor.action, 'author-unknown', '認不出作者照舊先不指定')
})

test('#4865 單上有人工驗收標籤時照舊人工優先', () => {
  const plan = planVerify({ issue: open(['bug', '領取-雪', LABEL_VERIFY, '驗收-芋圓']), comments, labelEvents, roster: ROSTER, workload: BUSY, now: NOW })
  assert.equal(plan.action, 'adopt-label')
  assert.equal(plan.who, '芋圓')
})

test('#4865 改回兩輪：第二輪也重設，原驗收人是改回後新指定的那位', () => {
  const round2 = [
    ...comments,
    say('【自動】指定驗收人：雯，請在 6 小時內回結果', '2026-12-17T02:40:00Z', 'github-actions[bot]'),
    say('雯：結果：沒過\n剩：無', '2026-12-17T03:00:00Z'),
  ]
  const events2 = [...labelEvents, ev('labeled', LABEL_FIX, '2026-12-17T03:00:05Z'), ev('unlabeled', LABEL_VERIFY, '2026-12-17T03:00:30Z', 'github-actions[bot]'), ev('labeled', LABEL_VERIFY, '2026-12-17T04:00:00Z'), ev('unlabeled', LABEL_FIX, '2026-12-17T04:00:01Z')]
  assert.equal(relabelTimes(events2).length, 2)
  const plan = planVerify({ issue: relabelIssue, comments: round2, labelEvents: events2, roster: ROSTER, workload: BUSY, now: Date.parse('2026-12-17T05:00:00Z') })
  assert.equal(plan.who, '雯')
  assert.match(plan.notice, /原驗收人優先/)
  const midway = planVerify({ issue: open(['bug', '領取-雪', LABEL_VERIFY, LABEL_FIX]), comments: round2, labelEvents: events2.slice(0, -1), roster: ROSTER, workload: BUSY, now: Date.parse('2026-12-17T04:00:00Z') })
  assert.equal(midway, null, '還掛著待修時不動')
})

test('#4865 改回之前的「部分／剩：真機」不再被巡檢拿去補轉關單', () => {
  const device = [say('【自動】指定驗收人：雯，請在 6 小時內回結果', '2026-12-17T00:21:49Z', 'github-actions[bot]'), say('雯：結果：部分\n剩：真機：安卓按返回', '2026-12-17T00:24:09Z')]
  assert.equal(pendingDeviceRemainder(device).item, '安卓按返回')
  assert.equal(pendingDeviceRemainder(device, labelEvents), null)
})

const fakeTool = ({ comments: c, labelEvents: e, issue }) => {
  const calls = []
  return {
    calls,
    issue: () => issue,
    comments: () => c,
    labelEvents: n => { calls.push(['label-events', n]); return e },
    labelNames: () => ROSTER.map(who => `領取-${who}`),
    recentComments: () => [],
    recentLabelEvents() { return everyoneActive(this.labelNames()) },
    openIssues: () => [{ ...issue, number: 4789 }, { number: 1, state: 'open', labels: [{ name: '驗收-雯' }, { name: '驗收-雯' }] }],
    pushedPrs: () => [],
    add: (n, names) => calls.push(['add', n, ...names]),
    remove: (n, names) => calls.push(['remove', n, ...names]),
    comment: (n, body) => calls.push(['comment', n, body]),
    ensureLabel: name => calls.push(['ensure-label', name]),
  }
}

test('#4865 接線：掛等驗收的事件與每小時巡檢都讀標籤紀錄，改回的單指定雯並留言', () => {
  for (const env of [{ EVENT: 'verify-labeled', ISSUE_NUMBER: '4789' }, { EVENT: 'verify-patrol' }]) {
    const tool = fakeTool({ comments, labelEvents, issue: relabelIssue })
    assert.deepEqual(runEvent(env, tool, () => {}, NOW), [4789], env.EVENT)
    assert.ok(tool.calls.some(c => c[0] === 'label-events' && c[1] === 4789))
    assert.deepEqual(tool.calls.find(c => c[0] === 'add'), ['add', 4789, '驗收-雯'])
    assert.match(tool.calls.find(c => c[0] === 'comment')[2], /^【自動】指定驗收人：雯，[\s\S]*原驗收人優先。$/)
  }
})

test('#4865 接線：合併事件指定時也帶標籤紀錄', () => {
  const tool = fakeTool({ comments: [], labelEvents: [], issue: open(['領取-雪']) })
  tool.pushedPrs = () => [{ number: 4820, title: '修好（#4789）', body: '', merge_commit_sha: 'de07467e4abcdef0' }]
  runEvent({ EVENT: 'pushed', BEFORE: 'a', AFTER: 'b' }, tool, () => {}, NOW)
  assert.ok(tool.calls.some(c => c[0] === 'label-events' && c[1] === 4789))
})

test('#4865 真路徑：ghTool 翻頁讀標籤紀錄、只留換標籤的事件，翻滿 10 頁報錯不當成沒有', () => {
  const asked = []
  const page = n => [...real.labelEvents.map(e => ({ ...e, id: n })), { event: 'closed', created_at: '2026-12-17T04:28:02Z' }]
  const run = args => { asked.push(args[1]); return JSON.stringify(/page=1$/.test(args[1]) ? [...page(1), ...Array.from({ length: 85 }, () => ({ event: 'mentioned' }))] : page(2)) }
  const got = ghTool('o/r', run).labelEvents(4789)
  assert.equal(asked[0], 'repos/o/r/issues/4789/events?per_page=100&page=1')
  assert.equal(asked.length, 2)
  assert.equal(got.length, real.labelEvents.length * 2)
  assert.ok(got.every(e => e.event === 'labeled' || e.event === 'unlabeled'))
  const full = JSON.stringify(Array.from({ length: 100 }, () => ({ event: 'labeled', label: { name: 'bug' } })))
  assert.throws(() => ghTool('o/r', () => full).labelEvents(4789), /#4789 的標籤紀錄翻滿 10 頁還沒讀完/)
})

test('#4865 人物表：改回後人工掛上驗收-雯，正在驗欄列得到；fetchIssues 也讀標籤紀錄', () => {
  const iso = '2026-12-17T04:27:00Z'
  const issue = open(['bug', '領取-雪', LABEL_VERIFY, '驗收-雯'])
  const asked = []
  const run = args => {
    asked.push(args[1])
    if (/\/issues\?/.test(args[1])) return JSON.stringify([issue])
    if (/\/issues\/4789\/comments/.test(args[1])) return JSON.stringify(until(real.comments, iso))
    if (/\/issues\/4789\/events/.test(args[1])) return JSON.stringify([...until(real.labelEvents, iso), { event: 'mentioned', created_at: iso }])
    throw new Error(`沒預期的呼叫：${args.join(' ')}`)
  }
  const text = formatVerifyColumn(verifyRows(fetchIssues(run), Date.parse(iso)))
  assert.match(text, /\| 雯 \| #4789（指定時間不明） \|/)
  assert.ok(asked.includes('repos/{owner}/{repo}/issues/4789/events?per_page=100&page=1'))
  assert.equal(verifyRows([{ ...issue, comments: until(real.comments, iso) }], Date.parse(iso)).length, 0, '沒讀標籤紀錄時這張從欄上消失')
})

test('#4865 改回當下機器就指定、同一秒留言：指定算在改回之後，下一輪不再重設重指', () => {
  const cut = comments.findIndex(c => c.created_at >= '2026-12-17T02:16:41Z')
  const same = [...comments.slice(0, cut), say('【自動】指定驗收人：雯，請在 6 小時內回結果', '2026-12-17T02:16:41Z', 'github-actions[bot]'), ...comments.slice(cut)]
  assert.equal(same[cut - 1].created_at < '2026-12-17T02:16:41Z', true)
  assert.equal(verifyState(same, labelEvents).assigned.who, '雯')
  assert.equal(planVerify({ issue: open(['bug', '領取-雪', LABEL_VERIFY, '驗收-雯']), comments: same, labelEvents, roster: ROSTER, workload: BUSY, now: NOW }), null)
})
