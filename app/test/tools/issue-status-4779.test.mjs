import test from 'node:test'
import assert from 'node:assert/strict'
import { LABEL_FIX, LABEL_VERIFY, LABEL_WAIT_DEVICE, assignComment, authorUnknownComment, deviceComment, deviceMissingComment, ghTool, labelRepairComment, mergedComment, remindComment, runEvent, verifyReminder } from '../../../.github/scripts/issue-status.mjs'
import { everyoneActive } from '../helpers/verify-activity.mjs'

const HOUR = 60 * 60 * 1000
const at = ms => new Date(ms).toISOString()
const assign = { body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(0) }
const device = (item = '安卓真機按返回鍵') => ({
  body: `布丁：結果：部分\n剩：真機：${item}\n看了什麼：讀碼\n跑了什麼：本機測試\n對照單上哪一條：驗收第二條`,
  created_at: at(HOUR),
})
const labels = names => names.map(name => ({ name }))

function world({ targetLabels = [LABEL_VERIFY, '領取-皮皮', '驗收-布丁'], comments = [assign, device()], checklistBody = '清單說明\n', withChecklist = true, extraTargets = [], failCloseOnce = [] } = {}) {
  const issues = new Map()
  const commentsByIssue = new Map([[50, [...comments]]])
  const calls = []
  const logs = []
  const closeFailures = new Set(failCloseOnce)
  if (withChecklist) issues.set(900, { number: 900, state: 'open', title: '真機驗收清單（0.3）', labels: [], body: checklistBody })
  issues.set(50, { number: 50, state: 'open', title: '要補轉的單', labels: labels(targetLabels), body: '' })
  for (const extra of extraTargets) {
    issues.set(extra.number, { number: extra.number, state: 'open', title: extra.title ?? '另一張要補轉的單', labels: labels(extra.labels ?? targetLabels), body: '' })
    commentsByIssue.set(extra.number, [...extra.comments])
  }
  const tool = {
    issue: n => issues.get(n) ?? null,
    comments: n => [...(commentsByIssue.get(n) ?? [])],
    labelEvents: () => [],
    openIssues: () => [...issues.values()].filter(issue => issue.state === 'open'  && !issue.pull_request),
    labelNames: () => ['領取-皮皮', '領取-布丁', '領取-芋圓'],
    recentComments: () => [],
    recentLabelEvents() { return everyoneActive(this.labelNames()) },
    checklist: () => [...issues.values()].find(issue => issue.state === 'open' && issue.title.startsWith('真機驗收清單')) ?? null,
    trusted: () => true,
    ensureLabel: name => calls.push(['ensure-label', name]),
    add: (n, names) => {
      calls.push(['add', n, ...names])
      for (const name of names) if (!issues.get(n).labels.map(label => label.name).includes(name)) issues.get(n).labels.push({ name })
    },
    remove: (n, names) => {
      calls.push(['remove', n, ...names])
      issues.get(n).labels = issues.get(n).labels.filter(label =>!names.includes(label.name))
    },
    comment: (n, body) => {
      calls.push(['comment', n, body])
      commentsByIssue.set(n, [...(commentsByIssue.get(n) ?? []), { body, created_at: at(3 * HOUR) }])
    },
    setBody: (n, body) => { calls.push(['setBody', n]); issues.get(n).body = body },
    close: n => {
      calls.push(['close', n])
      if (closeFailures.delete(n)) throw new Error('關單那一步失敗（模擬）')
      issues.get(n).state = 'closed'
    },
  }
  return {
    tool,
    issues,
    commentsByIssue,
    calls,
    logs,
    patrol: (now = 2 * HOUR) => runEvent({ EVENT: 'verify-patrol' }, tool, line => logs.push(line), now),
    checklistLines: n => (issues.get(900)?.body.match(new RegExp(`^[-*] \\[[ xX]\\] #${n}(?:\\s|$)`, 'gm')) ?? []).length,
    commentsOn: n => commentsByIssue.get(n) ?? [],
  }
}

test('#4779 漏補：等驗收、最後有效驗收留言剩真機但未轉清單，巡檢補轉進清單並關原單', () => {
    const w = world()
    assert.deepEqual(w.patrol(), [50])
    assert.equal(w.issues.get(50).state, 'closed')
    assert.equal(w.checklistLines(50), 1)
    assert.match(w.issues.get(900).body, /- \[ \] #50 安卓真機按返回鍵/)
    assert.equal(w.issues.get(50).labels.map(label => label.name).includes(LABEL_VERIFY), false)
    assert.equal(w.commentsOn(50).filter(c => c.body.includes('已記到真機驗收清單 #900')).length, 1)
})

test('#4779 已轉不重複：巡檢重跑不加第二筆、不重複留言；掃到舊快照也以重讀到的已關狀態為準', () => {
    const w = world()
    w.patrol()
    const callsAfterFirst = w.calls.length
    assert.deepEqual(w.patrol(3 * HOUR), [])
    assert.equal(w.calls.length, callsAfterFirst)
    assert.equal(w.checklistLines(50), 1)

    const stale = world()
    stale.patrol()
    const staleSnapshot = { number: 50, state: 'open', title: '要補轉的單', labels: labels([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']), body: '' }
    stale.tool.openIssues = () => [staleSnapshot]
    const callsBeforeStale = stale.calls.length
    assert.deepEqual(stale.patrol(3 * HOUR), [])
    assert.equal(stale.calls.length, callsBeforeStale, '原單已關就不重複留言、關單或寫清單')
    assert.equal(stale.checklistLines(50), 1)
})

test('#4779 清單已寫好只差關單：補關原單，清單不出現第二筆，也不重複留言', () => {
    const noticed = { body: deviceComment({ checklist: 900, item: '安卓真機按返回鍵' }), created_at: at(2 * HOUR) }
    const w = world({ checklistBody: '清單說明\n- [ ] #50 安卓真機按返回鍵\n', comments: [assign, device(), noticed] })
    assert.deepEqual(w.patrol(), [50])
    assert.equal(w.issues.get(50).state, 'closed')
    assert.equal(w.checklistLines(50), 1)
    assert.deepEqual(w.calls.filter(c => c[0] === 'setBody' || c[0] === 'comment'), [])

    const beforeComment = world({ checklistBody: '清單說明\n- [ ] #50 安卓真機按返回鍵\n' })
    assert.deepEqual(beforeComment.patrol(), [50])
    assert.equal(beforeComment.checklistLines(50), 1)
    assert.deepEqual(beforeComment.calls.map(c => c[0]), ['comment', 'close', 'remove'])

    const checked = world({ checklistBody: '清單說明\n- [x] #50 安卓真機按返回鍵\n', comments: [assign, device(), noticed] })
    assert.deepEqual(checked.patrol(), [50])
    assert.equal(checked.checklistLines(50), 1, '已勾掉的那筆就是轉好的紀錄，不再加一筆沒勾的')
    assert.deepEqual(checked.calls.filter(c => c[0] === 'setBody' || c[0] === 'comment'), [])
  const otherNoticed = { body: deviceComment({ checklist: 900, item: '別的項目' }), created_at: at(2 * HOUR) }
  const mismatched = world({ comments: [assign, device(), otherNoticed] })
  assert.deepEqual(mismatched.patrol(), [50])
  assert.equal(mismatched.checklistLines(50), 1)
  assert.equal(mismatched.commentsOn(50).filter(c => c.body.includes('安卓真機按返回鍵') && c.body.includes('已記到真機驗收清單')).length, 1, '舊項目已告知的留言不擋這次項目的告知')
})

test('#4779 驗收後又回報問題不關：真機結論之後有人留言，巡檢不補轉、不關單', () => {
    for (const later of ['布丁：還是有問題，返回鍵按了沒反應', '布丁：結果：沒過\n剩：無\n看了什麼：真機']) {
      const w = world({ comments: [assign, device(), { body: later, created_at: at(2 * HOUR) }] })
      assert.deepEqual(w.patrol(), [], later)
      assert.equal(w.issues.get(50).state, 'open')
      assert.equal(w.checklistLines(50), 0)
      assert.deepEqual(w.calls.filter(c => c[0] === 'setBody' || c[0] === 'close'), [])
    }
})

test('#4779 改掛待修不關：等驗收又掛待修、或只掛待修，巡檢都不補轉', () => {
    for (const targetLabels of [[LABEL_VERIFY, LABEL_FIX, '領取-皮皮'], [LABEL_FIX, '領取-皮皮']]) {
      const w = world({ targetLabels })
      assert.deepEqual(w.patrol(), [])
      assert.equal(w.issues.get(50).state, 'open')
      assert.equal(w.checklistLines(50), 0)
      assert.deepEqual(w.calls, [])
    }
})

test('#4779 動手前緊貼重讀留言與標籤：掃描後狀態中途改變就不補轉、不留言、不關單', () => {
    const changes = [
      ['有人回報問題', w => w.commentsByIssue.get(50).push({ body: '布丁：還是有問題，返回鍵按了沒反應', created_at: at(2 * HOUR) })],
      ['改掛待修', w => w.issues.get(50).labels.push({ name: LABEL_FIX })],
      ['改掛等遇到再驗', w => w.issues.get(50).labels.push({ name: LABEL_WAIT_DEVICE })],
      ['拿掉等驗收', w => { w.issues.get(50).labels = w.issues.get(50).labels.filter(label => ![label.name].includes(LABEL_VERIFY)) }],
      ['新一輪合併留言', w => w.commentsByIssue.get(50).push({ body: mergedComment({ pr: 99, sha: 'abcdef0123456789', milestone: '0.3' }), created_at: at(2 * HOUR) })],
      ['未知自動留言', w => w.commentsByIssue.get(50).push({ body: '【自動】新的機器通知：狀態已改變', created_at: at(2 * HOUR) })],
      ['新的真機項目取代舊結論', w => w.commentsByIssue.get(50).push(device('新項目'))],
    ]
    for (const [name, change] of changes) {
      const w = world()
      const checklist = w.tool.checklist
      let changed = false
      w.tool.checklist = () => { if (!changed) { changed = true; change(w) } return checklist() }
      assert.deepEqual(w.patrol(), [], name)
      assert.equal(w.issues.get(50).state, 'open', name)
      assert.equal(w.checklistLines(50), 0, name)
      assert.deepEqual(w.calls.filter(c => c[0] === 'setBody' || c[0] === 'comment' || c[0] === 'close'), [], name)
    }

    const noticedMidway = world({ checklistBody: '清單說明\n- [ ] #50 安卓真機按返回鍵\n' })
    const checklist = noticedMidway.tool.checklist
    let noticed = false
    noticedMidway.tool.checklist = () => {
      if (!noticed) { noticed = true; noticedMidway.commentsByIssue.get(50).push({ body: deviceComment({ checklist: 900, item: '安卓真機按返回鍵' }), created_at: at(2 * HOUR) }) }
      return checklist()
    }
    assert.deepEqual(noticedMidway.patrol(), [50])
    assert.equal(noticedMidway.issues.get(50).state, 'closed')
    assert.deepEqual(noticedMidway.calls.filter(c => c[0] === 'setBody' || c[0] === 'comment'), [], '中途已留言告知就不重複留言')

    const changedWhileWriting = world()
    const setBody = changedWhileWriting.tool.setBody
    changedWhileWriting.tool.setBody = (n, body) => {
      setBody(n, body)
      changedWhileWriting.commentsByIssue.get(50).push({ body: '布丁：寫清單時發現還是有問題', created_at: at(2 * HOUR) })
    }
    assert.deepEqual(changedWhileWriting.patrol(), [])
    assert.equal(changedWhileWriting.issues.get(50).state, 'open', '寫清單後狀態改變就不留言、不關單')
    assert.equal(changedWhileWriting.checklistLines(50), 1)
    assert.deepEqual(changedWhileWriting.calls.filter(c => c[0] === 'comment' || c[0] === 'close'), [])
})

test('#4779 清單去重看單號、項目與勾選：新項目不遺失，已勾未告知再記一筆未勾的', () => {
    const oldOpen = world({ checklistBody: '清單說明\n- [ ] #50 舊項目\n' })
    assert.deepEqual(oldOpen.patrol(), [50])
    assert.equal(oldOpen.checklistLines(50), 2, '同一張單的舊項目未勾，不擋新項目')
    assert.match(oldOpen.issues.get(900).body, /- \[ \] #50 舊項目/)
    assert.match(oldOpen.issues.get(900).body, /- \[ \] #50 安卓真機按返回鍵/)
    assert.equal(oldOpen.issues.get(50).state, 'closed')

    const noticed = { body: deviceComment({ checklist: 900, item: '安卓真機按返回鍵' }), created_at: at(2 * HOUR) }
    const noticedButMissing = world({ checklistBody: '清單說明\n- [ ] #50 舊項目\n', comments: [assign, device(), noticed] })
    assert.deepEqual(noticedButMissing.patrol(), [50])
    assert.equal(noticedButMissing.checklistLines(50), 2, '已告知但清單只有舊項目，新項目照樣補上')
    assert.match(noticedButMissing.issues.get(900).body, /- \[ \] #50 安卓真機按返回鍵/)
    assert.deepEqual(noticedButMissing.calls.filter(c => c[0] === 'comment'), [], '已告知就不重複留言')

    const checkedNotNoticed = world({ checklistBody: '清單說明\n- [x] #50 安卓真機按返回鍵\n' })
    assert.deepEqual(checkedNotNoticed.patrol(), [50])
    assert.equal(checkedNotNoticed.checklistLines(50), 2, '已勾但沒告知，證明不了是這次轉的，再記一筆未勾的')
    assert.match(checkedNotNoticed.issues.get(900).body, /- \[x\] #50 安卓真機按返回鍵/)
    assert.match(checkedNotNoticed.issues.get(900).body, /- \[ \] #50 安卓真機按返回鍵/)
    assert.equal(checkedNotNoticed.commentsOn(50).filter(c => c.body.includes('已記到真機驗收清單 #900')).length, 1)
    assert.equal(checkedNotNoticed.issues.get(50).state, 'closed')
})

test('#4779 已知自動留言在真機結論之後不擋補漏；未知自動留言不補；較新的真機結論取代舊項目', () => {
    const known = [
      assignComment({ who: '芋圓', previous: '布丁', authors: ['皮皮'] }),
      remindComment({ who: '布丁' }),
      authorUnknownComment(),
      labelRepairComment('照指定留言保留「驗收-布丁」。'),
      verifyReminder(['依據「看了什麼：…」']),
      deviceMissingComment(),
    ]
    for (const body of known) {
      const w = world({ comments: [assign, device(), { body, created_at: at(2 * HOUR) }] })
      assert.deepEqual(w.patrol(), [50], body.split('\n')[0])
      assert.equal(w.issues.get(50).state, 'closed', body.split('\n')[0])
      assert.equal(w.checklistLines(50), 1, body.split('\n')[0])
    }

    for (const body of ['【自動】主線失敗：這張先不要關', '【自動】指定驗收人布丁', '【自動】新的機器通知：狀態已改變']) {
      const w = world({ comments: [assign, device(), { body, created_at: at(2 * HOUR) }] })
      assert.deepEqual(w.patrol(), [], body)
      assert.equal(w.issues.get(50).state, 'open', body)
      assert.equal(w.checklistLines(50), 0, body)
      assert.deepEqual(w.calls.filter(c => c[0] === 'setBody' || c[0] === 'comment' || c[0] === 'close'), [], body)
    }

    const superseded = world({ comments: [assign, device('舊項目'), device('新項目')] })
    assert.deepEqual(superseded.patrol(), [50])
    assert.match(superseded.issues.get(900).body, /- \[ \] #50 新項目/)
    assert.doesNotMatch(superseded.issues.get(900).body, /舊項目/)
})

test('#4779 新一輪合併後不拿舊真機結論補關；掛等遇到再驗也不補轉', () => {
    const merged = world({ comments: [assign, device(), { body: mergedComment({ pr: 99, sha: 'abcdef0123456789', milestone: '0.3' }), created_at: at(25 * HOUR) }] })
    merged.patrol(25 * HOUR)
    assert.equal(merged.issues.get(50).state, 'open')
    assert.equal(merged.checklistLines(50), 0)
    assert.deepEqual(merged.calls.filter(c => c[0] === 'setBody' || c[0] === 'close'), [])

    const waiting = world({ targetLabels: [LABEL_VERIFY, LABEL_WAIT_DEVICE, '領取-皮皮', '驗收-布丁'] })
    waiting.patrol()
    assert.equal(waiting.issues.get(50).state, 'open')
    assert.equal(waiting.checklistLines(50), 0)
    assert.deepEqual(waiting.calls.filter(c => c[0] === 'setBody' || c[0] === 'close'), [])
})

test('#4779 單張補漏失敗不擋其他單：失敗有紀錄、下一輪重試補完且不重複', () => {
    const w = world({
        extraTargets: [{ number: 51, comments: [assign, device('Windows 真機升級')] }],
        failCloseOnce: [50],
    })
    assert.throws(() => w.patrol(), /#50/)
    assert.match(w.logs.join('\n'), /#50 沒處理成：關單那一步失敗/)
    assert.equal(w.issues.get(51).state, 'closed', '一張失敗不擋另一張補漏')
    assert.equal(w.issues.get(50).state, 'open')
    assert.equal(w.checklistLines(50), 1)
    assert.equal(w.checklistLines(51), 1)

    assert.deepEqual(w.patrol(3 * HOUR), [50])
    assert.equal(w.issues.get(50).state, 'closed')
    assert.equal(w.checklistLines(50), 1)
    assert.equal(w.commentsOn(50).filter(c => c.body.includes('已記到真機驗收清單 #900')).length, 1)
})

test('#4779 找不到真機清單：先不關、只提醒一次，下一輪不重複留言，清單開好後自動補', () => {
    const w = world({ withChecklist: false })
    assert.throws(() => w.patrol(), /#50/)
    assert.equal(w.issues.get(50).state, 'open')
    assert.equal(w.commentsOn(50).filter(c => c.body.includes('找不到開著的真機驗收清單')).length, 1)
    assert.throws(() => w.patrol(3 * HOUR), /#50/)
    assert.equal(w.commentsOn(50).filter(c => c.body.includes('找不到開著的真機驗收清單')).length, 1, '每小時重試不洗版')

    w.issues.set(900, { number: 900, state: 'open', title: '真機驗收清單（0.3）', labels: [], body: '清單說明\n' })
    assert.deepEqual(w.patrol(4 * HOUR), [50])
    assert.equal(w.issues.get(50).state, 'closed')
    assert.equal(w.checklistLines(50), 1)
})

function githubWorld(deviceAuthor) {
  const target = { number: 50, state: 'open', title: '要補轉的單', labels: labels([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']), user: { login: 'gsit1206', type: 'User' }}
  const checklist = { number: 900, state: 'open', title: '真機驗收清單（0.3）', labels: [], body: '清單說明\n', user: { login: 'gsit1206', type: 'User' }}
  const comments = [
    { ...assign, user: { login: 'github-actions[bot]', type: 'Bot' }},
    { ...device(), user: deviceAuthor },
  ]
  const writes = []
  const run = (args, input) => {
    const path = args[0] === 'api' && args[1]!== '-X'? args[1]: ''
    const who = path.match(/^repos\/o\/r\/collaborators\/([^/]+)\/permission$/)?.[1]
    if (who) return JSON.stringify({ permission: decodeURIComponent(who) === 'gsit1206'? 'write': 'read' })
    if (path.startsWith('repos/o/r/issues?state=open')) return JSON.stringify([target, checklist])
    if (path.startsWith('repos/o/r/labels?')) return JSON.stringify(['領取-皮皮', '領取-布丁', '領取-芋圓'].map(name => ({ name })))
    if (path.startsWith('repos/o/r/issues/comments?since=')) return '[]'
    if (path.startsWith('repos/o/r/issues/events?')) return JSON.stringify(everyoneActive(['領取-皮皮', '領取-布丁', '領取-芋圓']))
    if (path.startsWith('repos/o/r/issues/50/comments?')) return JSON.stringify(comments)
    if (path.startsWith('repos/o/r/issues/50/events?')) return '[]'
    if (path.startsWith('search/issues?')) return JSON.stringify({ items: [checklist] })
    if (path === 'repos/o/r/issues/50') return JSON.stringify(target)
    if (path === 'repos/o/r/issues/900') return JSON.stringify(checklist)
    writes.push([args, input])
    if (args[3] === 'repos/o/r/issues/900') checklist.body = JSON.parse(input).body
    if (args[3] === 'repos/o/r/issues/50') target.state = JSON.parse(input).state
    return '{}'
  }
  return {
    target,
    checklist,
    writes,
    patrol: () => runEvent({ EVENT: 'verify-patrol' }, ghTool('o/r', run), () => {}, 2 * HOUR),
  }
}

test('#4779 真的 GitHub 路徑：可信留言者的真機結論漏轉，巡檢寫清單、留言、關單', () => {
    const w = githubWorld({ login: 'gsit1206', type: 'User' })
    assert.deepEqual(w.patrol(), [50])
    assert.match(w.checklist.body, /- \[ \] #50 安卓真機按返回鍵/)
    assert.equal(w.target.state, 'closed')
    assert.equal(w.writes.filter(([args]) => args[0] === 'issue' && args.at(-1).includes('已記到真機驗收清單 #900')).length, 1)
})

test('#4779 真的 GitHub 路徑：外人的真機結論不算，巡檢不補轉不關單', () => {
    const w = githubWorld({ login: 'passerby', type: 'User' })
    assert.deepEqual(w.patrol(), [])
    assert.equal(w.target.state, 'open')
    assert.doesNotMatch(w.checklist.body, /#50/)
    assert.deepEqual(w.writes, [])
})
