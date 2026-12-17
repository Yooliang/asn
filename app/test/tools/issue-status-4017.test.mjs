import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_FIX, LABEL_VERIFY, applyPlan, checklistHas, deviceRemainder, ghTool, issuesFromPr, isPack, listUnmarked, packMembers, runGh, mergedComment, planClosed, planFixLabeled, planMerged, runEvent, transferDevice, withChecklistLine, applyVerify, authorsOf, commentAuthors,pickVerifier, planVerify, rosterFromLabels, prAuthorsOf, resultIn, verifyState, workloadOf } from '../../../.github/scripts/issue-status.mjs'
import { everyoneActive } from '../helpers/verify-activity.mjs'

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
    labelEvents: () => [],
    labelNames: () => [],
    recentComments: () => [],
    recentLabelEvents() { return everyoneActive(this.labelNames()) },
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
  assert.equal((y.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length, 7, '七個工作都只拿預設分支的程式')
  assert.match(y, /schedule:\n {4}- cron: '17 \* \* \* \*'/)
  assert.match(y, /github\.event\.label\.name\s+==\s+'狀態-等驗收'/)
  assert.match(y, /EVENT: verify-patrol/)
  assert.match(y, /issue_comment:\n {4}types: \[created\]/)
  assert.match(y, /device-remainder:\n {4}if: \$\{\{ github\.event_name\s+==\s+'issue_comment' && !github\.event\.issue\.pull_request && contains\(github\.event\.issue\.labels\.\*\.name, '狀態-等驗收'\) \}\}/, '只在等驗收的單跑，PR 留言不跑')
  assert.match(y, /device-remainder:[\s\S]*?concurrency:\n {6}group: asn-issue-status-device-remainder\n {6}cancel-in-progress: false/, '兩張同時轉不會互相蓋清單')
  assert.match(y, /verify-patrol:\n {4}needs: patrol-due\n {4}if: \$\{\{ needs\.patrol-due\.outputs\.due == 'true' \}\}\n {4}concurrency:\n {6}group: asn-issue-status-device-remainder\n {6}cancel-in-progress: false/, '巡檢補漏與留言轉單進同一排隊群組，不同時動同一張單或同一張清單')
  assert.match(y, /EVENT: commented\n {10}ISSUE_NUMBER: \$\{\{ github\.event\.issue\.number \}\}\n {10}COMMENT_BODY: \$\{\{ github\.event\.comment\.body \}\}\n {10}COMMENT_AUTHOR: \$\{\{ github\.event\.comment\.user\.login \}\}\n {10}COMMENT_AUTHOR_TYPE: \$\{\{ github\.event\.comment\.user\.type \}\}/, '留言內容與留言者只走 env')
  assert.equal((y.match(/issue_comment:/g) ?? []).length, 1, '留言觸發只有一個，兩個留言工作共用')
  assert.match(y, /verify-comment:\n {4}needs: device-remainder\n {4}if: \$\{\{ always\(\) && !cancelled\(\) && github\.event_name\s+==\s+'issue_comment' && !github\.event\.issue\.pull_request && contains\(github\.event\.issue\.labels\.\*\.name, '狀態-等驗收'\) \}\}/, '格式檢查排在真機轉單後面，轉單失敗或被跳過也要跑（always），條件式仍擋 PR 與沒掛等驗收的單')
  assert.match(y, /EVENT: comment\n {10}ISSUE_NUMBER: \$\{\{ github\.event\.issue\.number \}\}\n {10}ISSUE_IS_PR: \$\{\{ github\.event\.issue\.pull_request != null \}\}\n {10}ISSUE_LABELS: \$\{\{ toJson\(github\.event\.issue\.labels\.\*\.name\) \}\}\n {10}COMMENT_BODY: \$\{\{ github\.event\.comment\.body \}\}\n {10}COMMENT_AUTHOR: \$\{\{ github\.event\.comment\.user\.login \}\}\n {10}COMMENT_AUTHOR_TYPE: \$\{\{ github\.event\.comment\.user\.type \}\}/, '格式檢查的留言內容、標籤與留言者只走 env')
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

const PERMISSIONS = { cwen0708: 'admin', gsit1206: 'write' }
const judge = () => commentAuthors('o/r', args => JSON.stringify({ permission: PERMISSIONS[args[1].split('/')[4]] ?? 'read' }))
const byMate = { COMMENT_AUTHOR: 'cwen0708', COMMENT_AUTHOR_TYPE: 'User' }
const deviceTool = (issues, list) => {
  const tool = fakeTool(issues)
  tool.trusted = judge()
  tool.checklist = () => list
  tool.setBody = (n, body) => { tool.calls.push(['setBody', n, body]); if (issues[n]) issues[n] = { ...issues[n], body } }
  tool.close = n => tool.calls.push(['close', n])
  return tool
}
const checklistIssue = body => ({ state: 'open', title: '真機驗收清單（0.3.33 起，程式面已驗過的 12 張單）', labels: [], body })

test('#4645 只認固定兩行開頭：結果部分、剩真機加項目；過、沒過、剩無、項目空白、開頭不是這兩行都不算', () => {
  assert.equal(deviceRemainder('結果：部分\n剩：真機：安卓真機按一次返回鍵\n看了什麼：讀碼'), '安卓真機按一次返回鍵')
  assert.equal(deviceRemainder('\n結果：部分\n剩：真機：Windows 真機升級'), 'Windows 真機升級')
  assert.equal(deviceRemainder('布丁：結果：部分\n剩：真機：安卓真機按一次返回鍵'), '安卓真機按一次返回鍵', '指定驗收人署名寫法也算')
  assert.equal(deviceRemainder('**布丁：結果：部分**\n剩：真機：安卓真機按一次返回鍵'), '安卓真機按一次返回鍵', '粗體寫法與格式檢查一致認得')
  assert.equal(deviceRemainder('## 結果：部分\n剩：真機：安卓真機按一次返回鍵'), '安卓真機按一次返回鍵', '標題寫法與格式檢查一致認得')
  assert.equal(deviceRemainder('結果 : 部分\n剩 : 真機 : 安卓真機按一次返回鍵'), '安卓真機按一次返回鍵', '冒號前後空格與格式檢查一致認得')
  assert.equal(deviceRemainder('注意：結果：部分\n剩：真機：安卓真機'), null, '注意不是署名')
  assert.equal(deviceRemainder('【自動】結果：部分\n剩：真機：安卓真機'), null, '機器留言不觸發轉單')
  assert.equal(deviceRemainder('【領取】布丁\n結果：部分\n剩：真機：安卓真機'), null, '領取留言不觸發轉單')
  assert.equal(deviceRemainder('結果：部分\n剩：真機：〈項目〉'), null, '佔位項目不算有寫')
  assert.equal(deviceRemainder('結果：過\n剩：無'), null)
  assert.equal(deviceRemainder('結果：沒過\n剩：真機：安卓'), null)
  assert.equal(deviceRemainder('結果：部分\n剩：無'), null)
  assert.equal(deviceRemainder('結果：部分\n剩：真機：'), null)
  assert.equal(deviceRemainder('驗收：部分\n結果：部分\n剩：真機：安卓'), null)
  assert.equal(deviceRemainder(''), null)
})

test('#4645 清單加一行：帶原單號、沒勾；同一單號同一項目沒勾就不重複加，同一單號的新項目不遺失，勾掉的舊項不擋新項', () => {
  const body = '清單說明\n\n- [ ] #4553 安卓真機拖動\n- [x] #4533 返回鍵\n'
  assert.equal(withChecklistLine(body, 4288, 'Windows 與手機雙向'), `${body}- [ ] #4288 Windows 與手機雙向\n`)
  assert.equal(withChecklistLine(body, 4553, '安卓真機拖動'), body)
  assert.equal(withChecklistLine(body, 4553, '別的項目'), `${body}- [ ] #4553 別的項目\n`, '同一張單的舊項目未勾，不擋新項目')
  assert.equal(checklistHas(body, 4533), true)
  assert.equal(checklistHas(body, 455), false)
  assert.equal(checklistHas('* [ ] #4288（安卓）\n', 4288), true)
  assert.equal(withChecklistLine(body, 4533, '新的真機項'), `${body}- [ ] #4533 新的真機項\n`, '已勾掉的是舊項，新的真機項照樣記一條沒勾的')
})

test('#4645 整段走一次：等驗收單留言部分只差真機，清單多一條、原單留言指到清單、原單關掉，順序是先記清單才關', () => {
  const list = { number: 4647, ...checklistIssue('- [ ] #4553 安卓真機拖動\n') }
  const tool = deviceTool({ 4288: open([LABEL_VERIFY]), 4647: list }, list)
  const done = runEvent({ EVENT: 'commented', ISSUE_NUMBER: '4288', ...byMate, COMMENT_BODY: '結果：部分\n剩：真機：Windows 電腦與手機兩台雙向\n看了什麼：讀碼' }, tool)
  assert.deepEqual(done, [4288])
  assert.deepEqual(tool.calls.map(c => c[0]), ['setBody', 'comment', 'close', 'remove'])
  assert.equal(tool.calls[0][1], 4647)
  assert.match(tool.calls[0][2], /- \[ \] #4288 Windows 電腦與手機兩台雙向/)
  assert.match(tool.calls[1][2], /#4647/)
  assert.deepEqual(tool.calls[2], ['close', 4288])
})

test('#4645 不該動的不動：沒掛等驗收、掛了待修、已關、清單自己、留言格式不對，都不記清單也不關單', () => {
  const list = { number: 4647, ...checklistIssue('') }
  for (const issue of [open(), open([LABEL_VERIFY, LABEL_FIX]), { state: 'closed', labels: [{ name: LABEL_VERIFY }] }, { ...checklistIssue(''), labels: [{ name: LABEL_VERIFY }] }]) {
    const tool = deviceTool({ 9: issue, 4647: list }, list)
    assert.equal(transferDevice(tool, 9, '安卓真機'), false)
    assert.deepEqual(tool.calls, [])
  }
  const tool = deviceTool({ 9: open([LABEL_VERIFY]), 4647: list }, list)
  assert.deepEqual(runEvent({ EVENT: 'commented', ISSUE_NUMBER: '9', COMMENT_BODY: '結果：過\n剩：無' }, tool), [])
  assert.deepEqual(tool.calls, [])
})

test('#4645 找不到清單：原單不關、在原單留言講怎麼辦、整個工作失敗，不靜默', () => {
  const tool = deviceTool({ 9: open([LABEL_VERIFY]) }, null)
  assert.throws(() => transferDevice(tool, 9, '安卓真機'), /找不到開著的真機驗收清單/)
  assert.deepEqual(tool.calls.map(c => c[0]), ['comment'])
  assert.match(tool.calls[0][2], /先不關/)
})

test('#4645 清單上已有同一單號同一項目未勾：不重複加一行，照樣留言並關原單', () => {
  const list = { number: 4647, ...checklistIssue('- [ ] #4288 Windows 與手機雙向\n') }
  const tool = deviceTool({ 4288: open([LABEL_VERIFY]), 4647: list }, list)
  assert.equal(transferDevice(tool, 4288, 'Windows 與手機雙向'), true)
  assert.deepEqual(tool.calls.map(c => c[0]), ['comment', 'close', 'remove'])
})


test('#4645 外人留言不觸發：留言者沒有寫入權、或不是本專案的機器人，固定兩行也不記清單不關單', () => {
  const list = { number: 4647, ...checklistIssue('') }
  for (const [login, type] of [['passerby', 'User'], ['newcomer', 'User'], ['some-app[bot]', 'Bot']]) {
    const tool = deviceTool({ 9: open([LABEL_VERIFY]), 4647: list }, list)
    assert.deepEqual(runEvent({ EVENT: 'commented', ISSUE_NUMBER: '9', COMMENT_AUTHOR: login, COMMENT_AUTHOR_TYPE: type, COMMENT_BODY: '結果：部分\n剩：真機：安卓真機' }, tool), [])
    assert.deepEqual(tool.calls, [])
  }
})

test('#4645 兩張同時轉：清單被別人先寫了一條，重讀合併不蓋掉、自己那條也在才關單', () => {
  const list = { number: 4647, ...checklistIssue('- [ ] #4553 安卓真機拖動\n') }
  const issues = { 4288: open([LABEL_VERIFY]), 4647: list }
  const tool = deviceTool(issues, list)
  const setBody = tool.setBody
  let raced = false
  tool.setBody = (n, body) => {
    if (!raced) { raced = true; issues[4647] = { ...issues[4647], body: '- [ ] #4553 安卓真機拖動\n- [ ] #9999 別人先寫的\n' }; tool.calls.push(['setBody', n, body]); return }
    setBody(n, body)
  }
  assert.equal(transferDevice(tool, 4288, 'Windows 與手機雙向'), true)
  assert.match(issues[4647].body, /#9999 別人先寫的/)
  assert.match(issues[4647].body, /#4288 Windows 與手機雙向/)
})

test('#4645 真的找清單、寫清單、關單：只認可信作者、標題開頭、不是 PR 的最新一張，送出的參數與內容正確', () => {
  const calls = []
  const rows = [
    { number: 5001, title: '真機驗收清單（外人開的）', user: { login: 'passerby', type: 'User' } },
    { number: 5002, title: '不是真機驗收清單', user: { login: 'cwen0708', type: 'User' } },
    { number: 5003, title: '真機驗收清單（PR）', user: { login: 'cwen0708', type: 'User' }, pull_request: {} },
    { number: 4647, title: '真機驗收清單（0.3.33 起）', user: { login: 'cwen0708', type: 'User' }, author_association: 'CONTRIBUTOR' },
    { number: 4000, title: '真機驗收清單（舊的）', user: { login: 'gsit1206', type: 'User' } },
  ]
  const answer = items => args => {
    const login = args[1]?.match(/collaborators\/([^/]+)\/permission$/)?.[1]
    return JSON.stringify(login ? { permission: PERMISSIONS[login] ?? 'read' } : { items })
  }
  const run = (args, input) => {
    if (!args[1]?.includes('/collaborators/')) calls.push([args, input])
    return answer(rows)(args)
  }
  const tool = ghTool('o/r', run)
  assert.equal(tool.checklist().number, 4647)
  assert.match(calls[0][0][1], /^search\/issues\?q=.*&sort=created&order=desc&per_page=20$/)
  assert.match(decodeURIComponent(calls[0][0][1]), /repo:o\/r is:issue is:open in:title 真機驗收清單/)
  tool.setBody(4647, '清單\n- [ ] #4288 安卓真機\n')
  assert.deepEqual(calls[1], [['api', '-X', 'PATCH', 'repos/o/r/issues/4647', '--input', '-'], JSON.stringify({ body: '清單\n- [ ] #4288 安卓真機\n' })])
  tool.close(4288)
  assert.deepEqual(calls[2], [['api', '-X', 'PATCH', 'repos/o/r/issues/4288', '--input', '-'], JSON.stringify({ state: 'closed', state_reason: 'completed' })])
  assert.equal(ghTool('o/r', answer(rows.slice(0, 3))).checklist(), null)
})

test('#4645 workflow 沒帶留言者身分：固定兩行也不靜默略過，整個工作失敗講清楚缺什麼', () => {
  const list = { number: 4647, ...checklistIssue('') }
  const tool = deviceTool({ 9: open([LABEL_VERIFY]), 4647: list }, list)
  assert.throws(() => runEvent({ EVENT: 'commented', ISSUE_NUMBER: '9', COMMENT_BODY: '結果：部分\n剩：真機：安卓真機' }, tool), /COMMENT_AUTHOR/)
  assert.deepEqual(tool.calls, [])
})
