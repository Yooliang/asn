import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_FIX, LABEL_VERIFY, applyPlan, applyVerify, authorsOf, ghTool, issuesFromPr, isPack, listUnmarked, packMembers, pickVerifier, planVerify, rosterFromLabels, runGh, mergedComment, planClosed, planFixLabeled, planMerged, prAuthorsOf, resultIn, runEvent, verifyState, workloadOf } from '../../../.github/scripts/issue-status.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const real = JSON.parse(read('app/test/fixtures/issue-status/real-prs.json'))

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
    labelNames: () => [],
    openIssues: () => [],
  }
}
const open = (labels = []) => ({ state: 'open', labels: labels.map(name => ({ name })) })

test('#4017 真的 PR 說明：標題結尾的單號與「對應」那一行的單號都算，少做、復發單號裡的不算', () => {
  assert.deepEqual(issuesFromPr(real['3994']), [3988])
  assert.deepEqual(issuesFromPr(real['4003']), [2497, 2498])
  assert.deepEqual(issuesFromPr(real['4005']), [2863])
  assert.deepEqual(issuesFromPr(real['3982']), [2036])
})

test('#4017 說明裡寫「參考 #N」或 Refs 的單不算，標題有也一樣（只做了一部分）', () => {
  assert.deepEqual(issuesFromPr(real['3537']), [])
  assert.deepEqual(issuesFromPr({ title: '半張（#10）', body: '## 說明\n參考 #10。\n對應 #11。\n## 必填檢查\n少做：對應 #12' }), [11])
})

test('#4017 只認「必填檢查」之前的對應；沒有單號就沒有要處理的單', () => {
  assert.deepEqual(issuesFromPr({ title: 'chore: 整理', body: '## 說明\n整理一下。\n## 必填檢查\n- 少做：對應 #99' }), [])
  assert.deepEqual(issuesFromPr({ title: 'x（#5、#6）', body: '' }), [5, 6])
  assert.deepEqual(issuesFromPr({ title: 'x', body: '對應單號：#7、#8 和 #9。' }), [7, 8, 9])
  assert.deepEqual(issuesFromPr({}), [])
})

test('#4017 合併：開著的單掛等驗收、拿掉待修、留言；已關的單、PR 的號、不存在的號略過', () => {
  assert.deepEqual(planMerged(open([LABEL_FIX])), { add: [LABEL_VERIFY], remove: [LABEL_FIX], comment: true })
  assert.deepEqual(planMerged(open()), { add: [LABEL_VERIFY], remove: [], comment: true })
  assert.equal(planMerged({ state: 'closed', labels: [] }), null)
  assert.equal(planMerged({ state: 'open', pull_request: {}, labels: [] }), null)
  assert.equal(planMerged(null), null)
})

test('#4017 改掛待修：拿掉等驗收，沒有就不動；關單：兩個狀態都拿掉', () => {
  assert.deepEqual(planFixLabeled(open([LABEL_VERIFY, LABEL_FIX])), { add: [], remove: [LABEL_VERIFY], comment: false })
  assert.deepEqual(planFixLabeled(open([LABEL_FIX])).remove, [])
  assert.deepEqual(planClosed(open([LABEL_VERIFY, LABEL_FIX, 'bug'])).remove, [LABEL_VERIFY, LABEL_FIX])
  assert.deepEqual(planClosed(open(['bug'])).remove, [])
})

test('#4017 整段走一次：合併事件只動說明裡對應的單，留言寫哪張 PR、哪個提交', () => {
  const tool = fakeTool({ 2497: open(), 2498: open([LABEL_FIX]), 3994: { state: 'closed', labels: [] } })
  tool.pushedPrs = () => [{ number: 4003, title: real['4003'].title, body: real['4003'].body, merge_commit_sha: 'abcdef0123456789', milestone: { title: '0.3' } }]
  const done = runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool)
  assert.deepEqual(done, [2497, 2498])
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add').map(c => c[1]), [2497, 2498])
  assert.deepEqual(tool.calls.find(c => c[0] === 'remove'), ['remove', 2498, LABEL_FIX])
  const text = tool.calls.find(c => c[0] === 'comment')[2]
  assert.match(text, /#4003/)
  assert.match(text, /abcdef01/)
  assert.match(text, /里程碑 0\.3/)
  assert.match(text, new RegExp(LABEL_VERIFY))
  assert.match(text, new RegExp(LABEL_FIX))
})

test('#4017 PR 自己的號不處理；事件不認得就什麼都不做', () => {
  const tool = fakeTool({ 7: open() })
  tool.pushedPrs = () => [{ number: 7, title: 'x（#7）', body: '' }]
  assert.deepEqual(runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool), [])
  assert.deepEqual(runEvent({ EVENT: 'other' }, tool), [])
  assert.deepEqual(tool.calls, [])
})

test('#4017 改掛待修與關單的事件走對的計畫', () => {
  const tool = fakeTool({ 5: open([LABEL_VERIFY]), 6: open([LABEL_VERIFY, LABEL_FIX]) })
  assert.deepEqual(runEvent({ EVENT: 'fix-labeled', ISSUE_NUMBER: '5' }, tool), [5])
  assert.deepEqual(tool.calls, [['remove', 5, LABEL_VERIFY]])
  const t2 = fakeTool({ 6: open([LABEL_VERIFY, LABEL_FIX]) })
  assert.deepEqual(runEvent({ EVENT: 'closed', ISSUE_NUMBER: '6' }, t2), [6])
  assert.deepEqual(t2.calls, [['remove', 6, LABEL_VERIFY, LABEL_FIX]])
  assert.equal(applyPlan(fakeTool({}), 1, null, ''), false)
})

test('#4017 留言用白話：沒有里程碑就不寫那一段', () => {
  assert.doesNotMatch(mergedComment({ pr: 1, sha: 'abcdef0123' }), /里程碑/)
})

test('#4017 workflow：推送到主線、掛上待修、關單時跑；不用 pull_request_target、不拿 PR 的程式、不把 PR 的字放進命令列、權限最小', () => {
  const y = read('.github/workflows/asn-issue-status.yml')
  assert.match(y, /push:\n {4}branches: \[main\]/)
  assert.match(y, /issues:\n {4}types: \[labeled, closed\]/)
  assert.doesNotMatch(y, /pull_request_target|pull_request:/)
  assert.match(y, /if: \$\{\{ github\.event_name\s+==\s+'push' \}\}/)
  assert.match(y, /BEFORE: \$\{\{ github\.event\.before \}\}\n {10}AFTER: \$\{\{ github\.sha \}\}/)
  assert.match(y, /github\.event\.label\.name\s+==\s+'狀態-待修'/)
  assert.match(y, /permissions:\n {2}contents: read\n {2}issues: write\n {2}pull-requests: read/)
  assert.equal((y.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length, 3, '三個工作都只拿預設分支的程式')
  assert.doesNotMatch(y, /pull_request\.head/)
  for (const line of y.split('\n').filter(l => /^\s+run:/.test(l))) assert.doesNotMatch(line, /\$\{\{/, '命令列不插值')
  assert.doesNotMatch(y, /secrets\./)
})

const httpError = (code, text) => Object.assign(new Error(`gh: ${text} (HTTP ${code})`), { stderr: `gh: ${text} (HTTP ${code})` })

test('#4017 讀單、拿標籤出錯：只有 404 略過，其他（403 限流、連不上）一律丟出去，不當成沒事', () => {
  const asRun = err => () => { throw err }
  assert.equal(ghTool('o/r', asRun(httpError(404, 'Not Found'))).issue(5), null)
  assert.throws(() => ghTool('o/r', asRun(httpError(403, 'API rate limit exceeded'))).issue(5), /rate limit/)
  assert.throws(() => ghTool('o/r', asRun(new Error('spawn gh ENOENT'))).issue(5), /ENOENT/)
  assert.doesNotThrow(() => ghTool('o/r', asRun(httpError(404, 'Label does not exist'))).remove(5, [LABEL_FIX]))
  assert.throws(() => ghTool('o/r', asRun(httpError(403, 'Resource not accessible by integration'))).remove(5, [LABEL_FIX]), /not accessible/)
})

test('#4017 一張單失敗：其他單照常處理，原文記進紀錄，最後整個工作失敗', () => {
  const tool = fakeTool({ 2: open(), 3: open() })
  const real = tool.issue
  tool.issue = n => { if (n === 2) throw httpError(403, 'API rate limit exceeded'); return real(n) }
  const logs = []
  tool.pushedPrs = () => [{ number: 9, title: 'x', body: '對應 #2、#3。' }]
  assert.throws(() => runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool, t => logs.push(t)), /#2/)
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add').map(c => c[1]), [3])
  assert.match(logs.join('\n'), /#2 沒處理成：.*rate limit/)
})

test('#4017 標題寫「參考 #N」也排除；沒有「必填檢查」小標時，從勾選列或復發單號起就不再認對應', () => {
  assert.deepEqual(issuesFromPr({ title: '接 #4017 的 A（參考 #4017）', body: '## 說明\n對應 #4017 的 A。' }), [])
  assert.deepEqual(issuesFromPr({ title: 'x（#3）', body: '## 說明\n對應 #3。\n- [x] 這張少做了什麼？ 說明：對應 #50 還沒做\n## 復發單號\n對應 #51' }), [3])
  assert.deepEqual(issuesFromPr({ title: 'x', body: '對應 #4。\n## 復發單號\n不是復發：對應 #60' }), [4])
  assert.deepEqual(issuesFromPr({ title: 'x', body: '對應 #4。\n- [ ] 少做\n  - 對應 #61' }), [4])
  assert.deepEqual(issuesFromPr({ title: 'y（#3988）', body: real['3994'].body.replace('## 必填檢查', '## 檢查').replace(/^## 復發單號[\s\S]*$/m, '## 復發單號\n不是復發：對應 #3999') }), [3988])
})

test('#4017 B 只列清單：合過 PR、單還開著、沒有狀態標籤的才列，已有狀態、已關、PR 的號、參考的不列；不改任何東西', () => {
  const tool = fakeTool({ 10: { ...open(), title: '要驗' }, 11: open([LABEL_VERIFY]), 12: open([LABEL_FIX]), 13: { state: 'closed', labels: [] }, 14: { state: 'open', pull_request: {}, labels: [] } })
  tool.mergedPrs = since => {
    assert.equal(since, '2026-11-01')
    return [
      { number: 100, title: 'a（#10）', body: '' },
      { number: 101, title: 'b', body: '對應 #10、#11、#12、#13、#14。\n參考 #15' },
      { number: 102, title: 'c（#15）', body: '參考 #15' },
    ]
  }
  assert.deepEqual(listUnmarked(tool, '2026-11-01'), [{ issue: 10, title: '要驗', prs: [100, 101] }])
  assert.deepEqual(tool.calls, [])
})

test('#4017 B 列清單的指令不改任何東西：腳本的 list 模式只印出來', () => {
  const src = read('.github/scripts/issue-status.mjs')
  const body = src.slice(src.indexOf("process.env.EVENT === 'list'"), src.indexOf("process.exit(0)"))
  assert.doesNotMatch(body, /\.(add|remove|comment)\(/)
})

test('#4017 B 真倉庫的回應會超過 1 MiB：預設的 gh 呼叫不能因為緩衝不夠而失敗', () => {
  const out = runGh(['-e', 'process.stdout.write("x".repeat(3 * 1024 * 1024))'], undefined, process.execPath)
  assert.equal(out.length, 3 * 1024 * 1024)
})

const compareText = (shas, total = shas.length) => JSON.stringify({ total_commits: total, commits: shas.map(sha => ({ sha })) })
const prRow = (number, extra = {}) => ({ number, title: `t${number}`, body: '', merged_at: '2026-12-14T00:00:00Z', base: { ref: 'main' }, ...extra })

test('#4017 推送：範圍內每個提交都查它屬於哪張 PR，只留已合併、目標是主線的，同一張只算一次，按號碼排', () => {
  const asked = []
  const answers = { 'repos/o/r/compare/b...a?per_page=100&page=1': compareText(['c1', 'c2', 'c3']), 'repos/o/r/commits/c1/pulls?per_page=100': JSON.stringify([prRow(20), prRow(21, { merged_at: null })]), 'repos/o/r/commits/c2/pulls?per_page=100': JSON.stringify([prRow(20), prRow(5), prRow(30, { base: { ref: 'dev' } })]), 'repos/o/r/commits/c3/pulls?per_page=100': '[]' }
  const run = args => { asked.push(args[1]); return answers[args[1]] ?? assert.fail(`沒預期的呼叫 ${args[1]}`) }
  assert.deepEqual(ghTool('o/r', run).pushedPrs('b', 'a').map(p => p.number), [5, 20])
  assert.equal(asked.length, 4)
})

test('#4017 推送：新分支第一次（前一個提交全零）只看那一個提交；提交太多讀不完就丟錯，不當成沒單', () => {
  const run = args => (args[1].includes('/compare/') ? assert.fail('不該比較') : JSON.stringify([prRow(8)]))
  assert.deepEqual(ghTool('o/r', run).pushedPrs('0000000000000000000000000000000000000000', 'a').map(p => p.number), [8])
  const short = args => (args[1].includes('/compare/') ? compareText(['c1'], 300) : '[]')
  assert.throws(() => ghTool('o/r', short).pushedPrs('b', 'a'), /只讀到 \d+ 個/)
})

test('#4017 推送：同一張 PR 已經掛過等驗收就不再留言；合併包一次進多張各自處理', () => {
  assert.equal(planMerged(open([LABEL_VERIFY])), null)
  assert.deepEqual(planMerged(open([LABEL_VERIFY, LABEL_FIX])).remove, [LABEL_FIX])
  const tool = fakeTool({ 2: open(), 3: open([LABEL_VERIFY, '領取-皮皮']), 4: open() })
  tool.pushedPrs = () => [{ number: 10, title: 'a（#2）', body: '' }, { number: 11, title: 'b（#3）', body: '' }, { number: 12, title: 'c', body: '對應 #4。' }]
  assert.deepEqual(runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool), [2, 4])
})

test('#4017 合併包：不看包自己，展開說明裡每一行「- #N（」的原張 PR，用原張的標題與說明認單；展開不到（404）的略過', () => {
  const body = '## 說明\n- #3992（`f962`）啟動設定（＃3981）\n- #4034（`8b96`）窄版（＃3284）\n- #9999（`0000`）不存在\n\nCloses #3981'
  assert.equal(isPack({ title: '合併包 auto-20261214-124611： #3992 #4034' }), true)
  assert.equal(isPack({ title: '正常的修正（#12）' }), false)
  assert.deepEqual(packMembers({ body }), [3992, 4034, 9999])
  const answers = {
    'repos/o/r/compare/b...a?per_page=100&page=1': compareText(['c1']),
    'repos/o/r/commits/c1/pulls?per_page=100': JSON.stringify([prRow(4060, { title: '合併包 auto-20261214-124611： #3992 #4034', body })]),
    'repos/o/r/pulls/3992': JSON.stringify(prRow(3992, { title: '啟動設定（#3981）' })),
    'repos/o/r/pulls/4034': JSON.stringify(prRow(4034, { title: '窄版（#3284）', merged_at: null })),
  }
  const run = args => { if (args[1] === 'repos/o/r/pulls/9999') throw httpError(404, 'Not Found'); return answers[args[1]] ?? assert.fail(`沒預期的呼叫 ${args[1]}`) }
  assert.deepEqual(ghTool('o/r', run).pushedPrs('b', 'a').map(p => p.number), [3992])
})

test('#4017 合併包整段走一次：包裡原張 PR 的單掛等驗收，包自己的號與提示字不被當成單', () => {
  const tool = fakeTool({ 3981: open(), 3284: open() })
  tool.pushedPrs = () => [{ number: 3992, title: '啟動設定（#3981）', body: '', merge_commit_sha: 'f962f275aa' }, { number: 4034, title: '窄版', body: '## 說明\n對應 #3284。', merge_commit_sha: '8b96d33eaa' }]
  assert.deepEqual(runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool), [3981, 3284])
})

test('#4017 B 列清單翻頁：到起算日就停；翻滿上限還沒到起算日要丟錯，不能悄悄漏掉', () => {
  const page = updated => JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: i, merged_at: updated, updated_at: updated })))
  const pages = []
  const newer = args => { pages.push(args[1]); return page('2026-12-01T00:00:00Z') }
  assert.throws(() => ghTool('o/r', newer).mergedPrs('2026-11-01'), /翻滿 30 頁.*還沒到起算日 2026-11-01/)
  assert.equal(pages.length, 30)
  const stops = []
  const older = args => { stops.push(args[1]); return stops.length < 3 ? page('2026-12-01T00:00:00Z') : page('2026-10-01T00:00:00Z') }
  assert.equal(ghTool('o/r', older).mergedPrs('2026-11-01').length, 200)
  assert.equal(stops.length, 3)
  assert.equal(ghTool('o/r', () => '[]').mergedPrs('2026-11-01').length, 0)
})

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
  tool.labelNames = () => ['領取-皮皮', '領取-布丁']
  tool.openIssues = () => [{ number: 30, ...open(['領取-皮皮']) }, { number: 31, ...open([LABEL_VERIFY, '領取-皮皮']) }]
  tool.pushedPrs = () => [{ number: 40, title: 'x（#30）', body: '對應 #31。', merge_commit_sha: 'abcdef0123' }]
  assert.deepEqual(runEvent({ EVENT: 'pushed', BEFORE: 'b', AFTER: 'a' }, tool, () => {}, 0), [30, 31])
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add' && c[2] === '驗收-布丁').map(c => c[1]), [30, 31])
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

test('#4643 同一輪批次指定負載即時更新：巡檢 5 張不會全塞給同一個人', () => {
  const tool = fakeTool({})
  tool.labelNames = () => ['領取-皮皮', '領取-布丁', '領取-芋圓', '領取-蚵仔煎']
  tool.openIssues = () => [41, 42, 43, 44, 45].map(number => ({ number, ...open([LABEL_VERIFY, '領取-皮皮']) }))
  assert.deepEqual(runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, 0), [41, 42, 43, 44, 45])
  const counts = {}
  for (const c of tool.calls.filter(c => c[0] === 'add')) counts[c[2]] = (counts[c[2]] ?? 0) + 1
  assert.deepEqual(Object.values(counts).sort(), [1, 2, 2])
  assert.equal(counts['驗收-皮皮'], undefined)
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
