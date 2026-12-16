import test from 'node:test'
import assert from 'node:assert/strict'
import { LABEL_VERIFY, applyVerify, pickVerifier, planVerify } from '../../../.github/scripts/issue-status.mjs'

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
