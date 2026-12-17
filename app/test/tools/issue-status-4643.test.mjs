import test from 'node:test'
import assert from 'node:assert/strict'
import { LABEL_FIX, LABEL_VERIFY, LABEL_WAIT_DEVICE, applyVerify, authorsOf, ghTool, pickVerifier, planClosed, planFixLabeled, planVerify, prAuthorsOf, resultIn, rosterFromLabels, runEvent, verifyState, workloadOf } from '../../../.github/scripts/issue-status.mjs'
import { everyoneActive } from '../helpers/verify-activity.mjs'

const fakeTool = issues => {
  const calls = []
  return {
    calls,
    issue: n => issues[n] ?? null,
    add: (n, names) => calls.push(['add', n, ...names]),
    remove: (n, names) => calls.push(['remove', n, ...names]),
    comment: (n, body) => calls.push(['comment', n, body]),
    ensureLabel: name => calls.push(['ensure-label', name]),
    pushedPrs: () => [],
    comments: () => [],
    labelEvents: () => [],
    labelNames: () => [],
    recentComments: () => [],
    recentLabelEvents() { return everyoneActive(this.labelNames()) },
    openIssues: () => [],
  }
}
const open = (labels = []) => ({ state: 'open', labels: labels.map(name => ({ name })) })
const httpError = (code, text) => Object.assign(new Error(`gh: ${text} (HTTP ${code})`), { stderr: `gh: ${text} (HTTP ${code})` })

const HOUR = 60 * 60 * 1000
const at = ms => new Date(ms).toISOString()
const assignAt = (who, ms) => ({ body: `【自動】指定驗收人：${who}，請在 6 小時內回結果`, created_at: at(ms) })

test('#4643 驗收人名單取自領取標籤，小問與 Gemini 不在名單；手上單越少越優先，同數照單號輪流', () => {
  const roster = rosterFromLabels(['領取-皮皮', '領取-小問', '領取-Gemini', '領取-布丁', '領取-芋圓', '狀態-等驗收', '領取-皮皮'])
  assert.deepEqual(roster, ['布丁', '皮皮', '芋圓'])
  const load = workloadOf([
    { labels: [{ name: '領取-布丁' }] },
    { labels: [{ name: '驗收-布丁' }, { name: '領取-皮皮' }] },
    { pull_request: {}, labels: [{ name: '領取-芋圓' }] },
  ])
  assert.deepEqual(load, { '布丁': 2, '皮皮': 1 })
  assert.equal(pickVerifier({ roster, exclude: ['皮皮'], workload: load, seed: 4643 }), '芋圓')
  assert.equal(pickVerifier({ roster, exclude: roster, workload: {}, seed: 1 }), null)
})

test('#4643 掛等驗收就指定非作者：作者是領取標籤那位，指定留言與驗收標籤一起上', () => {
  const issue = { number: 10, ...open([LABEL_VERIFY, '領取-皮皮']) }
  const plan = planVerify({ issue, comments: [], roster: ['布丁', '皮皮', '芋圓'], workload: { '布丁': 3 }, now: 0 })
  assert.equal(plan.action, 'assign')
  assert.notEqual(plan.who, '皮皮')
  const tool = fakeTool({})
  assert.equal(applyVerify(tool, 10, plan, issue), true)
  assert.deepEqual(tool.calls[0], ['ensure-label', `驗收-${plan.who}`])
  assert.deepEqual(tool.calls[1], ['add', 10, `驗收-${plan.who}`])
  assert.match(tool.calls[2][2], new RegExp(`指定驗收人：${plan.who}`))
})

test('#4643 滿 4 小時提醒一次、滿 6 小時換下一位；提醒過不再提醒，換人不選作者與上一位', () => {
  const issue = { number: 11, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  const roster = ['布丁', '皮皮', '芋圓']
  assert.deepEqual(planVerify({ issue, comments: [assignAt('布丁', 0)], roster, now: 3 * HOUR }), null)
  assert.equal(planVerify({ issue, comments: [assignAt('布丁', 0)], roster, now: 4 * HOUR }).action, 'remind')
  const reminded = [assignAt('布丁', 0), { body: '【自動】提醒驗收人：布丁，這張單指定驗收已滿 4 小時', created_at: at(4 * HOUR) }]
  assert.equal(planVerify({ issue, comments: reminded, roster, now: 5 * HOUR }), null)
  const reassign = planVerify({ issue, comments: reminded, roster, now: 6 * HOUR })
  assert.deepEqual(reassign, { action: 'assign', who: '芋圓', previous: '布丁', removeLabels: ['驗收-布丁'], authors: ['皮皮'] })
  const tool = fakeTool({})
  applyVerify(tool, 11, reassign, issue)
  assert.deepEqual(tool.calls[0], ['remove', 11, '驗收-布丁'])
  assert.deepEqual(tool.calls[1], ['ensure-label', '驗收-芋圓'])
  assert.deepEqual(tool.calls[2], ['add', 11, '驗收-芋圓'])
  assert.match(tool.calls[3][2], /接替 布丁/)
})

test('#4643 已回結果就不再指定或換人；只差真機不受期限；新一輪合併後重新指定', () => {
  const issue = { number: 12, ...open([LABEL_VERIFY, '領取-皮皮']) }
  const roster = ['布丁', '皮皮', '芋圓']
  const done = [assignAt('布丁', 0), { body: '布丁：結果：部分\n剩：真機：紅米按返回鍵', created_at: at(HOUR) }]
  assert.equal(planVerify({ issue, comments: done, roster, now: 24 * HOUR }), null)
  const backlog = [{ body: '驗收：過（程式面；真機待出版後看，不關單）', created_at: at(0) }]
  assert.equal(planVerify({ issue, comments: backlog, roster, now: 24 * HOUR }).action, 'assign', '沒被指定的人寫的結果不算，照常指定')
  const again = [...done, { body: '【自動】#99 已合進主線（提交 abcdef01），這張單改掛「狀態-等驗收」', created_at: at(25 * HOUR) }]
  assert.equal(planVerify({ issue, comments: again, roster, now: 25 * HOUR }).action, 'assign')
  assert.equal(verifyState(done).result.deviceOnly, true)
})

test('#4643 待修與關單拿掉驗收人標籤；巡檢只動等驗收、沒待修的單', () => {
  assert.deepEqual(planFixLabeled(open([LABEL_VERIFY, '驗收-布丁'])).remove, [LABEL_VERIFY, '驗收-布丁'])
  assert.deepEqual(planClosed(open([LABEL_VERIFY, '驗收-布丁'])).remove, [LABEL_VERIFY, '驗收-布丁'])
  const tool = fakeTool({})
  tool.labelNames = () => ['領取-皮皮', '領取-布丁']
  tool.openIssues = () => [
    { number: 20, ...open([LABEL_VERIFY, '領取-皮皮']) },
    { number: 21, ...open([LABEL_VERIFY, LABEL_FIX, '領取-皮皮']) },
    { number: 22, ...open(['領取-皮皮']) },
  ]
  assert.deepEqual(runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, 0), [20])
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add'), [['add', 20, '驗收-布丁']])
})

test('#4643 合併事件掛等驗收的同時就指定，不等標籤事件；已掛等驗收的單也補指定', () => {
  const tool = fakeTool({ 30: open(['領取-皮皮']), 31: open([LABEL_VERIFY, '領取-皮皮']) })
  tool.labelNames = () => ['領取-皮皮', '領取-布丁', '領取-芋圓']
  tool.openIssues = () => [{ number: 30, ...open(['領取-皮皮']) }, { number: 31, ...open([LABEL_VERIFY, '領取-皮皮']) }, { number: 32, ...open(['領取-芋圓']) }, { number: 33, ...open(['領取-芋圓']) }]
  tool.pushedPrs = () => [{ number: 40, title: 'x（#30）', body: '對應 #31。', merge_commit_sha: 'abcdef0123' }]
  assert.deepEqual(runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool, () => {}, 0), [30, 31])
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add' && c[2].startsWith('驗收-')).map(c => [c[1], c[2]]), [[30, '驗收-布丁'], [31, '驗收-芋圓']], '芋圓手上單比較多，但布丁同一輪剛接的那張還沒回，第二張改給芋圓（#4662）')
})

test('#4643 驗收標籤不存在先建再掛：查得到不建、查不到建、同時被別人建好（422）不算失敗', () => {
  const calls = []
  const exists = ghTool('o/r', args => { calls.push(args); return '{}' })
  exists.ensureLabel('驗收-布丁')
  exists.ensureLabel('驗收-布丁')
  assert.equal(calls.length, 1, '同一輪查過就不再查')
  const created = []
  const missing = ghTool('o/r', args => {
    created.push(args)
    if (args[1].includes('/labels/')) throw httpError(404, 'Not Found')
    return '{}'
  })
  missing.ensureLabel('驗收-布丁')
  assert.deepEqual(created[1].slice(0, 3), ['api', '-X', 'POST'])
  assert.ok(created[1].includes('name=驗收-布丁'))
  assert.ok(created[1].some(a => a.startsWith('description=布丁')))
  const raced = ghTool('o/r', args => {
    if (args[1].includes('/labels/')) throw httpError(404, 'Not Found')
    throw httpError(422, 'Validation Failed: name already exists')
  })
  assert.doesNotThrow(() => raced.ensureLabel('驗收-芋圓'))
  assert.throws(() => ghTool('o/r', () => { throw httpError(403, 'API rate limit exceeded') }).ensureLabel('驗收-芋圓'), /rate limit/)
})

test('#4643 同一輪批次指定負載即時更新：巡檢 5 張不會全塞給同一個人；手上有沒回的就不疊，排不下的留給下一輪（#4662）', () => {
  const tool = fakeTool({})
  tool.labelNames = () => ['領取-皮皮', '領取-布丁', '領取-芋圓', '領取-蚵仔煎']
  tool.openIssues = () => [41, 42, 43, 44, 45].map(number => ({ number, ...open([LABEL_VERIFY, '領取-皮皮']) }))
  assert.deepEqual(runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, 0), [41, 42, 43])
  const counts = {}
  for (const c of tool.calls.filter(c => c[0] === 'add')) counts[c[2]] = (counts[c[2]] ?? 0) + 1
  assert.deepEqual(Object.values(counts).sort(), [1, 1, 1])
  assert.equal(counts['驗收-皮皮'], undefined)
  assert.equal(tool.calls.filter(c => c[0] === 'comment' && [44, 45].includes(c[1])).length, 0, '排不下的不留言')
})

test('#4643 連續換人不來回：歷任被指定者都排除，名單用完才回到最早那位（不選作者與現任）', () => {
  const roster = ['布丁', '皮皮', '芋圓', '蚵仔煎']
  const round = (comments, labelled, now) => planVerify({ issue: { number: 50, ...open([LABEL_VERIFY, '領取-皮皮', `驗收-${labelled}`]) }, comments, roster, now })
  const first = round([assignAt('布丁', 0)], '布丁', 6 * HOUR)
  assert.notEqual(first.who, '布丁')
  assert.notEqual(first.who, '皮皮')
  const second = round([assignAt('布丁', 0), assignAt(first.who, 6 * HOUR)], first.who, 12 * HOUR)
  assert.ok(!['布丁', '皮皮', first.who].includes(second.who), `第三位不能是歷任或作者，拿到 ${second.who}`)
  const third = round([assignAt('布丁', 0), assignAt(first.who, 6 * HOUR), assignAt(second.who, 12 * HOUR)], second.who, 18 * HOUR)
  assert.ok(!['皮皮', second.who].includes(third.who), '名單用完回到歷任可以，但不能是作者或現任')
})

test('#4643 作者來源不只領取標籤：領取留言、單本文作者、關聯 PR 作者都排除；認不到先不指定並留言講明', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 60, ...open([LABEL_VERIFY]) }
  assert.deepEqual(authorsOf(issue, [{ body: '【領取】皮皮 開始' }], roster), ['皮皮'])
  assert.deepEqual(authorsOf({ ...issue, body: '說明\n作者：布丁\n' }, [], roster), ['布丁'])
  assert.deepEqual(prAuthorsOf({ body: '作者：芋圓', user: { login: 'someone' } }, roster), ['芋圓'])
  assert.equal(planVerify({ issue, comments: [{ body: '【領取】皮皮 開始', created_at: at(0) }], roster, now: 0 }).who !== '皮皮', true)
  const unknown = planVerify({ issue, comments: [], roster, now: 0 })
  assert.equal(unknown.action, 'author-unknown')
  const tool = fakeTool({})
  applyVerify(tool, 60, unknown, issue)
  assert.match(tool.calls[0][2], /認不出作者/)
  assert.match(tool.calls[0][2], /領取-名字/)
  const told = [{ body: tool.calls[0][2], created_at: at(0) }]
  assert.equal(planVerify({ issue, comments: told, roster, now: HOUR }), null, '講過一次就不再重複留言')
})

test('#4643 合併事件用關聯 PR 的作者排除：單上沒領取標籤也不會指定到 PR 作者', () => {
  const tool = fakeTool({ 61: open() })
  tool.labelNames = () => ['領取-布丁', '領取-皮皮']
  tool.openIssues = () => [{ number: 61, ...open() }]
  tool.pushedPrs = () => [{ number: 62, title: 'x（#61）', body: '作者：布丁\n對應 #61。', merge_commit_sha: 'abcdef0123' }]
  assert.deepEqual(runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool, () => {}, 0), [61])
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add').map(c => c[2]), [LABEL_VERIFY, '驗收-皮皮'])
})

test('#4643 已回結果只認被指定的人，前綴放寬：別人或沒署名的結果不算，被指定者的各種寫法都算', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 70, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  const withResult = body => [assignAt('布丁', 0), { body, created_at: at(HOUR) }]
  assert.equal(planVerify({ issue, comments: withResult('皮皮：結果：過'), roster, now: 6 * HOUR }).action, 'assign', '作者自己寫過不算')
  assert.equal(planVerify({ issue, comments: withResult('結果：過'), roster, now: 6 * HOUR }).action, 'assign', '沒署名不算')
  for (const body of ['布丁：結果：過', '**布丁：驗收結果：部分通過**', '驗收者：布丁\n## 結果：沒過', '布丁：【驗收】過', '【布丁】驗收：過', '布丁：驗完了，結果：過']) {
    assert.equal(planVerify({ issue, comments: withResult(body), roster, now: 6 * HOUR }), null, body)
    assert.ok(resultIn(body, '布丁'), body)
  }
  const handedOver = [assignAt('布丁', 0), assignAt('芋圓', 6 * HOUR), { body: '布丁：結果：過', created_at: at(7 * HOUR) }]
  const issue2 = { number: 70, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-芋圓']) }
  assert.equal(planVerify({ issue: issue2, comments: handedOver, roster, now: 12 * HOUR }).action, 'assign', '上一位遲到的結果不算現任的')
})

test('#4643 標籤與留言不一致會修復：人工標籤不推翻、留言有標籤缺就補、舊標籤清掉', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const manual = { number: 80, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-芋圓']) }
  const adopt = planVerify({ issue: manual, comments: [], roster, now: 0 })
  assert.deepEqual(adopt, { action: 'adopt-label', who: '芋圓', previous: null, removeLabels: [], authors: ['皮皮'] })
  const t1 = fakeTool({})
  applyVerify(t1, 80, adopt, manual)
  assert.deepEqual(t1.calls.filter(c => c[0] !== 'comment'), [], '人工標籤不拿掉也不重掛')
  assert.match(t1.calls[0][2], /指定驗收人：芋圓/)
  assert.match(t1.calls[0][2], /人工/)
  const missingLabel = { number: 81, ...open([LABEL_VERIFY, '領取-皮皮']) }
  const repair = planVerify({ issue: missingLabel, comments: [assignAt('布丁', 0)], roster, now: HOUR })
  assert.equal(repair.action, 'repair-label')
  const t2 = fakeTool({})
  applyVerify(t2, 81, repair, missingLabel)
  assert.deepEqual(t2.calls, [['ensure-label', '驗收-布丁'], ['add', 81, '驗收-布丁']], '只補標籤，不重貼指定留言、不重置期限')
  const stale = { number: 82, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁', '驗收-芋圓']) }
  const clean = planVerify({ issue: stale, comments: [assignAt('布丁', 0), assignAt('芋圓', 6 * HOUR)], roster, now: 7 * HOUR })
  assert.deepEqual(clean.removeLabels, ['驗收-布丁'])
  const t3 = fakeTool({})
  applyVerify(t3, 82, clean, stale)
  assert.deepEqual(t3.calls, [['remove', 82, '驗收-布丁']])
  const overridden = { number: 83, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-芋圓']) }
  assert.equal(planVerify({ issue: overridden, comments: [assignAt('布丁', 0)], roster, now: HOUR }).action, 'adopt-label', '人工改掛別人不推翻，照人工標籤接手')
})

test('#4643 作者只在關聯 PR 出現也持久化：指定留言寫作者名單，巡檢換人認得到、不卡認不出作者', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 90, ...open([LABEL_VERIFY]) }
  const first = planVerify({ issue, comments: [], roster, workload: { '芋圓': 5 }, now: 0, extraAuthors: ['皮皮'] })
  assert.equal(first.who, '布丁')
  const tool = fakeTool({})
  applyVerify(tool, 90, first, issue)
  const assignedComment = tool.calls.find(c => c[0] === 'comment')[2]
  assert.match(assignedComment, /作者名單：皮皮。/)
  const comments = [{ body: assignedComment, created_at: at(0) }]
  assert.deepEqual(authorsOf(issue, comments, roster), ['皮皮'])
  const patrolIssue = { number: 90, ...open([LABEL_VERIFY, '驗收-布丁']) }
  const next = planVerify({ issue: patrolIssue, comments, roster, now: 6 * HOUR })
  assert.equal(next.action, 'assign')
  assert.equal(next.who, '芋圓')
  assert.equal(next.previous, '布丁')
})

test('#4643 雙驗收標籤會修復不永久卡：指定加人工清殘留，沒指定留言的兩個標籤留一位拿掉其餘', () => {
  const roster = ['布丁', '皮皮', '芋圓', '蚵仔煎']
  const both = { number: 91, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁', '驗收-芋圓']) }
  const repair = planVerify({ issue: both, comments: [assignAt('布丁', 0)], roster, now: HOUR })
  assert.equal(repair.action, 'repair-label')
  assert.equal(repair.who, '布丁')
  assert.deepEqual(repair.removeLabels, ['驗收-芋圓'])
  const t1 = fakeTool({})
  applyVerify(t1, 91, repair, both)
  assert.deepEqual(t1.calls[0], ['remove', 91, '驗收-芋圓'])
  assert.match(t1.calls[1][2], /保留「驗收-布丁」/)
  assert.match(t1.calls[1][2], /要改派請拿掉「驗收-布丁」/)
  const overdue = planVerify({ issue: both, comments: [assignAt('布丁', 0)], roster, workload: { '芋圓': 9 }, now: 6 * HOUR })
  assert.equal(overdue.action, 'assign')
  assert.equal(overdue.who, '蚵仔煎')
  assert.deepEqual(overdue.removeLabels.sort(), ['驗收-布丁', '驗收-芋圓'])
  const unassigned = { number: 92, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁', '驗收-芋圓']) }
  const adopt = planVerify({ issue: unassigned, comments: [], roster, workload: { '布丁': 3 }, now: 0 })
  assert.equal(adopt.action, 'adopt-label')
  assert.equal(adopt.who, '芋圓')
  assert.deepEqual(adopt.removeLabels, ['驗收-布丁'])
  const t2 = fakeTool({})
  applyVerify(t2, 92, adopt, unassigned)
  assert.deepEqual(t2.calls[0], ['remove', 92, '驗收-布丁'])
  assert.match(t2.calls[1][2], /指定驗收人：芋圓/)
  assert.match(t2.calls[1][2], /同時掛了/)
  assert.match(t2.calls[1][2], /作者名單：皮皮。/)
})

test('#4643 人工驗收標籤接手前先擋：作者、小問、Gemini、不在名單者都拿掉並留言講明，認不出作者不接手', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  for (const [label, reason] of [['驗收-皮皮', /是作者/], ['驗收-小問', /小問只收問題開單/], ['驗收-Gemini', /Gemini 是跨模型審查/], ['驗收-路人', /不在驗收人名單/]]) {
    const issue = { number: 93, ...open([LABEL_VERIFY, '領取-皮皮', label]) }
    const plan = planVerify({ issue, comments: [], roster, now: 0 })
    assert.equal(plan.action, 'assign', label)
    assert.ok(!['皮皮'].includes(plan.who), label)
    assert.deepEqual(plan.removeLabels, [label])
    const tool = fakeTool({})
    applyVerify(tool, 93, plan, issue)
    assert.deepEqual(tool.calls[0], ['remove', 93, label])
    const text = tool.calls.find(c => c[0] === 'comment')[2]
    assert.match(text, /擋下人工驗收標籤/)
    assert.match(text, reason)
  }
  const overridden = { number: 94, ...open([LABEL_VERIFY, '領取-芋圓', '驗收-芋圓']) }
  const repair = planVerify({ issue: overridden, comments: [assignAt('布丁', 0)], roster, now: HOUR })
  assert.equal(repair.action, 'repair-label')
  assert.equal(repair.who, '布丁')
  assert.deepEqual(repair.removeLabels, ['驗收-芋圓'])
  const t2 = fakeTool({})
  applyVerify(t2, 94, repair, overridden)
  assert.match(t2.calls.find(c => c[0] === 'comment')[2], /擋下人工驗收標籤.*是作者/)
  const unknown = { number: 95, ...open([LABEL_VERIFY, '驗收-布丁']) }
  assert.equal(planVerify({ issue: unknown, comments: [], roster, now: 0 }).action, 'author-unknown')
})

test('#4643 逾期又擋下人工標籤：換人成功留言不寫照原指定保留，換不到人才寫', () => {
  const issue = { number: 96, ...open([LABEL_VERIFY, '領取-芋圓', '驗收-芋圓']) }
  const comments = [assignAt('布丁', 0)]
  const plan = planVerify({ issue, comments, roster: ['布丁', '芋圓', '蚵仔煎'], now: 6 * HOUR })
  assert.equal(plan.action, 'assign')
  assert.equal(plan.who, '蚵仔煎')
  assert.equal(plan.previous, '布丁')
  assert.deepEqual(plan.removeLabels, ['驗收-芋圓'])
  const tool = fakeTool({})
  applyVerify(tool, 96, plan, issue)
  const text = tool.calls.find(c => c[0] === 'comment')[2]
  assert.match(text, /指定驗收人：蚵仔煎，接替 布丁/)
  assert.match(text, /擋下人工驗收標籤：「驗收-芋圓」是作者/)
  assert.doesNotMatch(text, /照原指定保留/)
  const stuck = planVerify({ issue, comments, roster: ['布丁', '芋圓'], now: 6 * HOUR })
  assert.equal(stuck.action, 'repair-label')
  assert.equal(stuck.who, '布丁')
  assert.deepEqual(stuck.removeLabels, ['驗收-芋圓'])
  assert.match(stuck.notice, /擋下人工驗收標籤.*照原指定保留 布丁。/)
  const early = planVerify({ issue, comments, roster: ['布丁', '芋圓', '蚵仔煎'], now: HOUR })
  assert.equal(early.action, 'repair-label')
  assert.match(early.notice, /照原指定保留 布丁。/)
})

test('#4643 掛「等遇到再驗」的單不指定、不提醒、不換人，已掛的驗收標籤拿掉', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const fresh = { number: 97, ...open([LABEL_VERIFY, '領取-皮皮', LABEL_WAIT_DEVICE]) }
  assert.equal(planVerify({ issue: fresh, comments: [], roster, now: 0 }), null)
  const assigned = { number: 98, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁', LABEL_WAIT_DEVICE]) }
  for (const now of [4 * HOUR, 6 * HOUR, 24 * HOUR]) {
    const plan = planVerify({ issue: assigned, comments: [assignAt('布丁', 0)], roster, now })
    assert.equal(plan.action, 'repair-label')
    assert.equal(plan.who, null)
    assert.deepEqual(plan.removeLabels, ['驗收-布丁'])
  }
  const tool = fakeTool({})
  const plan = planVerify({ issue: assigned, comments: [assignAt('布丁', 0)], roster, now: 6 * HOUR })
  assert.equal(applyVerify(tool, 98, plan, assigned), true)
  assert.deepEqual(tool.calls[0], ['remove', 98, '驗收-布丁'])
  assert.equal(tool.calls.some(c => c[0] === 'add' || c[0] === 'ensure-label'), false)
  assert.match(tool.calls.find(c => c[0] === 'comment')[2], /等遇到再驗.*不指定驗收人、不受期限/)
  const cleaned = { number: 98, ...open([LABEL_VERIFY, '領取-皮皮', LABEL_WAIT_DEVICE]) }
  assert.equal(planVerify({ issue: cleaned, comments: [assignAt('布丁', 0)], roster, now: 24 * HOUR }), null)
})
