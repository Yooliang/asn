import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LABEL_VERIFY, applyVerify, parseUnavailable, pickVerifier, planVerify, runEvent } from '../../../.github/scripts/issue-status.mjs'
import { everyoneActive } from '../helpers/verify-activity.mjs'

const HOUR = 60 * 60 * 1000
const at = ms => new Date(ms).toISOString()
const assignAt = (who, ms) => ({ body: `【自動】指定驗收人：${who}，請在 6 小時內回結果`, created_at: at(ms) })
const open = labels => ({ state: 'open', labels: labels.map(name => ({ name })) })
const fakeTool = () => {
  const calls = []
    return {
    calls,
    add: (n, names) => calls.push(['add', n, ...names]),
    remove: (n, names) => calls.push(['remove', n, ...names]),
    comment: (n, body) => calls.push(['comment', n, body]),
    ensureLabel: name => calls.push(['ensure-label', name]),
    }
}

test('#4662 不可用者被跳過改選下一位：手上單最少但不可用，指定次少的那位', () => {
  const roster = ['布丁', '皮皮', '芋圓', '西川']
  const workload = { '布丁': 0, '芋圓': 1, '西川': 2 }
  assert.equal(pickVerifier({ roster, exclude: ['皮皮'], unavailable: ['布丁'], workload, seed: 4662 }), '芋圓')
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮']) }
  const plan = planVerify({ issue, comments: [], roster, workload, now: 0, unavailable: ['布丁'] })
  assert.deepEqual(plan, { action: 'assign', who: '芋圓', previous: null, removeLabels: [], authors: ['皮皮'] })
})

test('#4662 全部不可用時不指定不留言：非作者都在不可用名單，計畫為空、套用不留言也不掛標籤', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮']) }
  const plan = planVerify({ issue, comments: [], roster, workload: {}, now: 0, unavailable: ['布丁', '芋圓'] })
  assert.equal(plan, null)
  const tool = fakeTool()
  assert.equal(applyVerify(tool, 4662, plan, issue), false)
  assert.deepEqual(tool.calls, [])
})

test('#4662 換人時不可用者不被回頭選中：歷任者不可用就跳過改選另一位歷任者，只剩不可用者就不換不留言', () => {
  const roster = ['布丁', '皮皮', '芋圓', '西川']
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  const comments = [assignAt('芋圓', 0), assignAt('西川', 6 * HOUR), assignAt('布丁', 12 * HOUR)]
  const plan = planVerify({ issue, comments, roster, workload: { '芋圓': 0, '西川': 5 }, now: 18 * HOUR, unavailable: ['芋圓'] })
  assert.deepEqual(plan, { action: 'assign', who: '西川', previous: '布丁', removeLabels: ['驗收-布丁'], authors: ['皮皮'] })
  const smallRoster = ['布丁', '皮皮', '芋圓']
  const stuck = planVerify({ issue, comments: [assignAt('芋圓', 0), assignAt('布丁', 6 * HOUR)], roster: smallRoster, workload: {}, now: 12 * HOUR, unavailable: ['芋圓'] })
  assert.equal(stuck, null)
  const tool = fakeTool()
  assert.equal(applyVerify(tool, 4662, stuck, issue), false)
  assert.deepEqual(tool.calls, [])
})

test('#4662 人工驗收標籤不擋：被標的人在不可用名單，照人工標籤接手', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  const plan = planVerify({ issue, comments: [], roster, workload: {}, now: 0, unavailable: ['布丁'] })
  assert.deepEqual(plan, { action: 'adopt-label', who: '布丁', previous: null, removeLabels: [], authors: ['皮皮'] })
})

test('#4662 多張合格人工標籤機器二選一跳過不可用者：不可用者手上單最少也保留可用者，全部不可用照人工標籤保留一位不產壞計畫', () => {
  const roster = ['布丁', '皮皮', '芋圓', '西川']
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁', '驗收-芋圓']) }
  const workload = { '布丁': 0, '芋圓': 1 }
  const plan = planVerify({ issue, comments: [], roster, workload, now: 0, unavailable: ['布丁'] })
  assert.deepEqual(plan, { action: 'adopt-label', who: '芋圓', previous: null, removeLabels: ['驗收-布丁'], authors: ['皮皮'], notice: '這張同時掛了 「驗收-布丁」、「驗收-芋圓」，照手上單數與輪流保留「驗收-芋圓」，拿掉其餘驗收標籤。' })
  const stuck = planVerify({ issue, comments: [], roster, workload, now: 0, unavailable: ['布丁', '芋圓'] })
  assert.deepEqual(stuck, { action: 'adopt-label', who: '布丁', previous: null, removeLabels: ['驗收-芋圓'], authors: ['皮皮'], notice: '這張同時掛了 「驗收-布丁」、「驗收-芋圓」，照手上單數與輪流保留「驗收-布丁」，拿掉其餘驗收標籤。' })
  assert.doesNotMatch(stuck.notice, /null/)
})

test('#4662 換人第一段跳過不可用者：未被指定過的候選裡手上單最少者不可用，改選次少的那位', () => {
  const roster = ['布丁', '皮皮', '芋圓', '西川']
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  const plan = planVerify({ issue, comments: [assignAt('布丁', 0)], roster, workload: { '芋圓': 0, '西川': 1 }, now: 6 * HOUR, unavailable: ['芋圓'] })
  assert.deepEqual(plan, { action: 'assign', who: '西川', previous: '布丁', removeLabels: ['驗收-布丁'], authors: ['皮皮'] })
})

test('#4662 擋下不合格人工標籤後改指定跳過不可用者：全部非作者不可用時留言講明不可用且只留一次', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-皮皮']) }
  const plan = planVerify({ issue, comments: [], roster, workload: { '布丁': 0, '芋圓': 1 }, now: 0, unavailable: ['布丁'] })
  assert.deepEqual(plan, { action: 'assign', who: '芋圓', previous: null, removeLabels: ['驗收-皮皮'], authors: ['皮皮'], notice: '擋下人工驗收標籤：「驗收-皮皮」是作者，不能驗自己的單，已拿掉。' })
  const stuck = planVerify({ issue, comments: [], roster, workload: {}, now: 0, unavailable: ['布丁', '芋圓'] })
  assert.deepEqual(stuck, { action: 'reject-label', who: null, previous: null, removeLabels: ['驗收-皮皮'], notice: '擋下人工驗收標籤：「驗收-皮皮」是作者，不能驗自己的單，已拿掉。名單裡其他非作者目前都不可用，先不指定，下一輪巡檢再試。' })
  const tool = fakeTool()
  assert.equal(applyVerify(tool, 4662, stuck, issue), true)
  assert.deepEqual(tool.calls.map(call => call[0]), ['remove', 'comment'])
  assert.match(tool.calls[1][2], /其他非作者目前都不可用/)
  const cleaned = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮']) }
  assert.equal(planVerify({ issue: cleaned, comments: [], roster, workload: {}, now: 0, unavailable: ['布丁', '芋圓'] }), null)
})

const runPick = (env, { comments = [], labels = [LABEL_VERIFY, '領取-皮皮'], now = 0 } = {}) => {
  const calls = []
  const tool = {
    calls,
    issue: n => ({ number: n, ...open(labels) }),
    add: (n, names) => calls.push(['add', n, ...names]),
    remove: (n, names) => calls.push(['remove', n, ...names]),
    comment: (n, body) => calls.push(['comment', n, body]),
    ensureLabel: () => {},
    pushedPrs: () => [],
    comments: () => comments,
    labelEvents: () => [],
    labelNames: () => ['領取-皮皮', '領取-布丁', '領取-芋圓'],
    recentComments: () => [],
    recentLabelEvents() { return everyoneActive(this.labelNames()) },
    openIssues: () => [{ number: 6, ...open(labels) }],
  }
  runEvent({ EVENT: 'verify-labeled', ISSUE_NUMBER: '6', ...env }, tool, () => {}, now)
  return calls
}

test('#4662 不可用名單解析：沒設、空字串、前後空白、空項、重複都當沒事，只留有名字的', () => {
  assert.deepEqual(parseUnavailable(undefined), [])
  assert.deepEqual(parseUnavailable(''), [])
  assert.deepEqual(parseUnavailable('  , ,'), [])
  assert.deepEqual(parseUnavailable(' 布丁 , 布丁,芋圓 ,'), ['布丁', '芋圓'])
})

test('#4662 變數真的傳進挑人：名單有人就跳過，名單空或沒設照舊', () => {
  const picked = env => runPick(env).find(c => c[0] === 'add')?.[2]
  assert.equal(picked({}), '驗收-布丁')
  assert.equal(picked({ ASN_VERIFY_UNAVAILABLE: '' }), '驗收-布丁')
  assert.equal(picked({ ASN_VERIFY_UNAVAILABLE: ' , ' }), '驗收-布丁')
  assert.equal(picked({ ASN_VERIFY_UNAVAILABLE: '布丁' }), '驗收-芋圓')
  assert.equal(picked({ ASN_VERIFY_UNAVAILABLE: ' 布丁 , 布丁 ' }), '驗收-芋圓')
  assert.equal(picked({ ASN_VERIFY_UNAVAILABLE: '布丁,芋圓' }), undefined)
})

test('#4662 已指定的人進了不可用名單、還沒回結果：巡檢那輪就換人，不等滿 6 小時；名單沒他就照舊不動', () => {
  const comments = [assignAt('布丁', 0)]
  const labels = [LABEL_VERIFY, '領取-皮皮', '驗收-布丁']
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 7, ...open(labels) }
  const plan = planVerify({ issue, comments, roster, workload: {}, now: HOUR, unavailable: ['布丁'] })
  assert.equal(plan.action, 'assign')
  assert.equal(plan.who, '芋圓')
  assert.equal(plan.previous, '布丁')
  assert.equal(plan.early, true)
  assert.equal(planVerify({ issue, comments, roster, workload: {}, now: HOUR, unavailable: ['芋圓'] }), null)
  assert.equal(planVerify({ issue, comments, roster, workload: {}, now: HOUR, unavailable: [] }), null)
  assert.equal(planVerify({ issue, comments, roster: ['布丁', '皮皮'], workload: {}, now: HOUR, unavailable: ['布丁'] }), null, '沒有別人可換就不動、不留言')
  const calls = runPick({ ASN_VERIFY_UNAVAILABLE: '布丁' }, { comments, labels, now: HOUR })
  assert.deepEqual(calls.filter(c => c[0] === 'add'), [['add', 6, '驗收-芋圓']])
  assert.match(calls.find(c => c[0] === 'comment')[2], /接替 布丁（布丁 目前不在驗收人可用名單，不等滿 6 小時，換下一位）/)
  assert.deepEqual(runPick({}, { comments, labels, now: HOUR }).filter(c => c[0] !== 'ensure-label'), [])
})

test('#4662 已指定不可用的人但已回結果：不換人', () => {
  const comments = [assignAt('布丁', 0), { body: '布丁：結果：過\n剩：無', created_at: at(HOUR) }]
  const issue = { number: 7, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  assert.equal(planVerify({ issue, comments, roster: ['布丁', '皮皮', '芋圓'], workload: {}, now: 2 * HOUR, unavailable: ['布丁'] }), null)
})

test('#4662 工作流程把變數傳進三個會挑人的工作', () => {
  const y = fs.readFileSync(new URL('../../../.github/workflows/asn-issue-status.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  for (const ev of ['pushed', 'verify-labeled', 'verify-patrol']) {
    assert.match(y, new RegExp(`EVENT: ${ev}\\n {10}ASN_VERIFY_UNAVAILABLE: \\$\\{\\{ vars\\.ASN_VERIFY_UNAVAILABLE \\}\\}`), ev)
  }
})
