import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_FIX, LABEL_VERIFY, applyPlan, ghTool, issuesFromPr, listUnmarked, runGh, mergedComment, planClosed, planFixLabeled, planMerged, runEvent } from '../../../.github/scripts/issue-status.mjs'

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
  const done = runEvent({ EVENT: 'merged', PR_NUMBER: '4003', PR_TITLE: real['4003'].title, PR_BODY: real['4003'].body, PR_SHA: 'abcdef0123456789', PR_MILESTONE: '0.3' }, tool)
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
  assert.deepEqual(runEvent({ EVENT: 'merged', PR_NUMBER: '7', PR_TITLE: 'x（#7）', PR_BODY: '' }, tool), [])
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

test('#4017 workflow：只在合併、掛上待修、關單時跑；不拿 PR 的程式、不把 PR 的字放進命令列、權限最小', () => {
  const y = read('.github/workflows/asn-issue-status.yml')
  assert.match(y, /pull_request_target:\n {4}types: \[closed\]\n {4}branches: \[main\]/)
  assert.match(y, /issues:\n {4}types: \[labeled, closed\]/)
  assert.match(y, /github\.event\.pull_request\.merged == true/)
  assert.match(y, /github\.event\.label\.name\s+==\s+'狀態-待修'/)
  assert.match(y, /permissions:\n {2}contents: read\n {2}issues: write\n {2}pull-requests: read/)
  assert.equal((y.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length, 3, '三個工作都只拿預設分支的程式')
  assert.doesNotMatch(y, /pull_request\.head/)
  for (const line of y.split('\n').filter(l => /^\s+run:/.test(l))) assert.doesNotMatch(line, /\$\{\{/, '命令列不插值')
  assert.doesNotMatch(y, /secrets\./)
  assert.match(y, /PR_TITLE: \$\{\{ github\.event\.pull_request\.title \}\}/)
  assert.match(y, /PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/)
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
  assert.throws(() => runEvent({ EVENT: 'merged', PR_NUMBER: '9', PR_TITLE: 'x', PR_BODY: '對應 #2、#3。' }, tool, t => logs.push(t)), /#2/)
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
