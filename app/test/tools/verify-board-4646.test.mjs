import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fetchIssues, formatVerifyColumn, remainingText, verifyRows } from '../../../.github/scripts/verify-board.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8')
const NOW = Date.parse('2026-12-16T12:00:00Z')
const issue = (number, labels, comments = [], extra = {}) => ({ number, state: 'OPEN', labels: labels.map(name => ({ name })), comments, ...extra })
const assign = (name, at) => ({ body: `【自動】指定驗收人：${name}，請在 6 小時內回結果：通過就關單；沒過就改掛「狀態-待修」並寫哪裡沒過。`, created_at: at })

test('#4646 正在驗欄：被指定的驗收人與單號都在欄裡，剩餘時間照指定留言算', () => {
const rows = verifyRows([
issue(101, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T10:30:00Z')]),
issue(99, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T05:00:00Z')]),
issue(102, ['狀態-等驗收'], [assign('布丁', '2026-12-16T11:45:00Z')]),
], NOW)
const text = formatVerifyColumn(rows)
assert.match(text, /\| 夥伴 \| 正在驗 \|/)
assert.match(text, /\| 皮皮 \| #99（已逾時 1 小時）、#101（剩 4 小時 30 分） \|/)
assert.match(text, /\| 布丁 \| #102（剩 5 小時 45 分） \|/)
})

test('#4646 只列開著的等驗收單：已關、待修、PR、沒指定驗收人的都不進欄', () => {
const rows = verifyRows([
issue(201, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')], { state: 'CLOSED' }),
issue(202, ['狀態-待修', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')]),
issue(203, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')], { pull_request: {}}),
issue(204, ['狀態-等驗收']),
], NOW)
assert.deepEqual(rows, [])
assert.match(formatVerifyColumn(rows), /\| （無） \|/)
})

test('#4646 換人後以最新指定為準；標籤與留言對不上時照標籤、時間不明照實寫', () => {
const rows = verifyRows([
issue(301, ['狀態-等驗收', '驗收-芋圓'], [assign('皮皮', '2026-12-16T06:00:00Z'), assign('芋圓', '2026-12-16T11:00:00Z')]),
issue(302, ['狀態-等驗收', '驗收-小悠'], [assign('皮皮', '2026-12-16T11:00:00Z')]),
], NOW)
const text = formatVerifyColumn(rows)
assert.match(text, /\| 芋圓 \| #301（剩 5 小時） \|/)
assert.match(text, /\| 小悠 \| #302（指定時間不明） \|/)
assert.doesNotMatch(text, /皮皮/)
})

test('#4646 剩餘時間邊界：剛好到期寫已到期、逾時不到一小時只寫分', () => {
assert.equal(remainingText(Date.parse('2026-12-16T06:00:00Z'), NOW), '已到期')
assert.equal(remainingText(Date.parse('2026-12-16T05:30:00Z'), NOW), '已逾時 30 分')
assert.equal(remainingText(null, NOW), '指定時間不明')
})

test('#4646 規則登記：開發紀律寫正在驗欄與這支腳本', () => {
assert.match(read('docs/開發紀律.md'), /正在驗/)
assert.match(read('docs/開發紀律.md'), /verify-board\.mjs/)
})

test('#4646 指定留言錨定行首：一般留言提到或引用「指定驗收人」不算指定、不覆蓋真的指定', () => {
  const rows = verifyRows([
    issue(501, ['狀態-等驗收'], [{ body: '我覺得指定驗收人：布丁 比較好', created_at: '2026-12-16T11:00:00Z' }]),
    issue(502, ['狀態-等驗收', '驗收-皮皮'], [
      assign('皮皮', '2026-12-16T11:00:00Z'),
      { body: '> 【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: '2026-12-16T11:30:00Z' },
    ]),
  ], NOW)
  const text = formatVerifyColumn(rows)
  assert.match(text, /\| 皮皮 \| #502（剩 5 小時） \|/)
  assert.doesNotMatch(text, /布丁|#501/)
})

test('#4646 同時兩個驗收標籤：以最新指定留言為準，對不上就照實標不明、不默默取第一個', () => {
  const rows = verifyRows([
    issue(601, ['狀態-等驗收', '驗收-皮皮', '驗收-布丁'], [assign('布丁', '2026-12-16T11:00:00Z')]),
    issue(602, ['狀態-等驗收', '驗收-皮皮', '驗收-布丁'], [assign('芋圓', '2026-12-16T11:00:00Z')]),
    issue(603, ['狀態-等驗收', '驗收-小悠', '驗收-西川']),
  ], NOW)
  const text = formatVerifyColumn(rows)
  assert.match(text, /\| 布丁 \| #601（剩 5 小時） \|/)
  assert.match(text, /\| 不明（多個驗收標籤：皮皮、布丁） \| #602（指定時間不明） \|/)
  assert.match(text, /\| 不明（多個驗收標籤：小悠、西川） \| #603（指定時間不明） \|/)
})

test('#4646 真路徑：fetchIssues 用 api 分頁讀等驗收單與留言，查詢參數正確、PR 不進欄', () => {
  const calls = []
  const run = args => {
    calls.push(args)
    const path = args[1] ?? ''
    if (/\/issues\?/.test(path)) return JSON.stringify([
      { number: 401, state: 'open', labels: [{ name: '狀態-等驗收' }, { name: '驗收-布丁' }] },
      { number: 402, state: 'open', labels: [{ name: '狀態-等驗收' }], pull_request: {} },
    ])
    if (/\/issues\/401\/comments/.test(path)) return JSON.stringify([assign('布丁', '2026-12-16T11:00:00Z')])
    if (/\/issues\/401\/events/.test(path)) return '[]'
    throw new Error(`沒預期的呼叫：${args.join(' ')}`)
  }
  const text = formatVerifyColumn(verifyRows(fetchIssues(run), NOW))
  assert.match(text, /\| 布丁 \| #401（剩 5 小時） \|/)
  assert.doesNotMatch(text, /#402/)
  assert.equal(calls.length, 3)
  assert.equal(calls[0][0], 'api')
  assert.match(calls[0][1], /^repos\/\{owner\}\/\{repo\}\/issues\?state=open&labels=%E7%8B%80%E6%85%8B-%E7%AD%89%E9%A9%97%E6%94%B6&per_page=100&page=1$/)
  assert.equal(calls[1][1], 'repos/{owner}/{repo}/issues/401/comments?per_page=100&page=1')
  assert.equal(calls[2][1], 'repos/{owner}/{repo}/issues/401/events?per_page=100&page=1')
})

test('#4646 留言超過 100 則翻頁讀完：最新指定在第二頁也判得到', () => {
  const filler = Array.from({ length: 100 }, (_, i) => ({ body: `一般留言 ${i}`, created_at: '2026-12-16T08:00:00Z' }))
  const calls = []
  const run = args => {
    calls.push(args[1])
    if (/\/issues\?/.test(args[1])) return JSON.stringify([{ number: 701, state: 'open', labels: [{ name: '狀態-等驗收' }, { name: '驗收-布丁' }] }])
    if (/page=1$/.test(args[1])) return JSON.stringify([assign('皮皮', '2026-12-16T06:00:00Z'), ...filler.slice(1)])
    if (/page=2$/.test(args[1])) return JSON.stringify([assign('布丁', '2026-12-16T11:00:00Z')])
    throw new Error(`沒預期的呼叫：${args.join(' ')}`)
  }
  const text = formatVerifyColumn(verifyRows(fetchIssues(run), NOW))
  assert.match(text, /\| 布丁 \| #701（剩 5 小時） \|/)
  assert.ok(calls.some(p => p.endsWith('/issues/701/comments?per_page=100&page=2')), '要翻到留言第二頁')
})

test('#4646 等驗收單超過 100 張翻頁讀完：第 101 張也進欄，不靜默截斷', () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({ number: 1000 + i, state: 'open', labels: [{ name: '狀態-等驗收' }] }))
  const run = args => {
    if (/\/issues\?.*page=1$/.test(args[1])) return JSON.stringify(page1)
    if (/\/issues\?.*page=2$/.test(args[1])) return JSON.stringify([{ number: 2001, state: 'open', labels: [{ name: '狀態-等驗收' }, { name: '驗收-布丁' }] }])
    if (/\/comments/.test(args[1])) return JSON.stringify(args[1].includes('/2001/') ? [assign('布丁', '2026-12-16T11:00:00Z')] : [])
    if (/\/events/.test(args[1])) return '[]'
    throw new Error(`沒預期的呼叫：${args.join(' ')}`)
  }
  const text = formatVerifyColumn(verifyRows(fetchIssues(run), NOW))
  assert.match(text, /\| 布丁 \| #2001（剩 5 小時） \|/)
})

test('#4646 翻頁翻滿上限就報錯不產出：等驗收單與留言都一樣，不靜默漏列', () => {
  const fullPage = JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: 3000 + i, state: 'open', labels: [{ name: '狀態-等驗收' }] })))
  assert.throws(() => fetchIssues(() => fullPage), /等驗收單超過 5000 筆/)
  const fullComments = JSON.stringify(Array.from({ length: 100 }, () => ({ body: '一般留言', created_at: '2026-12-16T08:00:00Z' })))
  const run = args => /\/issues\?/.test(args[1])
    ? JSON.stringify([{ number: 801, state: 'open', labels: [{ name: '狀態-等驗收' }] }])
    : fullComments
  assert.throws(() => fetchIssues(run), /#801 的留言超過 5000 筆/)
})

test('#4646 認法跟指定驗收人那邊同一份：待修、等遇到再驗不進欄，即使留著舊指定', () => {
  const rows = verifyRows([
    issue(1101, ['狀態-等驗收', '狀態-待修', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')]),
    issue(1102, ['狀態-等驗收', '等遇到再驗'], [assign('布丁', '2026-12-15T00:00:00Z')]),
  ], NOW)
  assert.deepEqual(rows, [])
})

test('#4646 合進主線後指定歸零：舊指定的時間不再拿來算逾時', () => {
  const rows = verifyRows([
    issue(1201, ['狀態-等驗收', '驗收-皮皮'], [
      assign('皮皮', '2026-12-16T05:00:00Z'),
      { body: '【自動】#1300 已合進主線（提交 abcdef12），這張單改掛「狀態-等驗收」。', created_at: '2026-12-16T11:00:00Z' },
    ]),
  ], NOW)
  assert.equal(formatVerifyColumn(rows).split('\n')[2], '| 皮皮 | #1201（指定時間不明） |')
})

test('#4646 驗收人已回結果就不算正在驗（#4789 的真實留言順序）', () => {
  const rows = verifyRows([
    issue(4789, ['bug', '狀態-等驗收', '領取-雪'], [
      { body: '【自動】#4796 已合進主線（提交 ab3327f7），這張單改掛「狀態-等驗收」。', created_at: '2026-12-16T23:34:58Z' },
      assign('米粒', '2026-12-16T23:35:00Z'),
      { body: '驗收員：指定驗收人由「米粒」（目前離線）改為「雯」，請在 6 小時內留言。', created_at: '2026-12-17T00:19:25Z' },
      { body: '【自動】指定驗收人：雯，照單上人工掛的「驗收-雯」標籤接手驗收，不推翻人工標籤。', created_at: '2026-12-17T00:21:49Z' },
      { body: '雯：結果：沒過\n剩：無\n看了什麼：主線 447d49dc1 上 #4796 的改動。', created_at: '2026-12-17T00:24:09Z' },
      { body: '（asn真）第 4 點由 #4820 修好，已在主線。待修改回等驗收，請照原驗收人重驗第 4 點。', created_at: '2026-12-17T02:16:43Z' },
    ]),
  ], Date.parse('2026-12-17T03:30:00Z'))
  assert.deepEqual(rows, [])
})

test('#4646 分頁讀到同一張單兩次：照後讀到的那筆（標籤較新），留言只讀一次', () => {
  const page1 = [
    { number: 901, state: 'open', labels: [{ name: '狀態-等驗收' }, { name: '驗收-布丁' }] },
    ...Array.from({ length: 99 }, (_, i) => ({ number: 5000 + i, state: 'open', labels: [{ name: '狀態-等驗收' }] })),
  ]
  const calls = []
  const run = args => {
    calls.push(args[1])
    if (/\/issues\?.*page=1$/.test(args[1])) return JSON.stringify(page1)
    if (/\/issues\?.*page=2$/.test(args[1])) return JSON.stringify([{ number: 901, state: 'open', labels: [{ name: '狀態-等驗收' }, { name: '狀態-待修' }, { name: '驗收-布丁' }] }])
    if (/\/comments/.test(args[1])) return JSON.stringify(args[1].includes('/901/') ? [assign('布丁', '2026-12-16T11:00:00Z')] : [])
    if (/\/events/.test(args[1])) return '[]'
    throw new Error(`沒預期的呼叫：${args.join(' ')}`)
  }
  const issues = fetchIssues(run)
  assert.equal(issues.filter(i => i.number === 901).length, 1)
  assert.deepEqual(issues.find(i => i.number === 901).labels.map(l => l.name), ['狀態-等驗收', '狀態-待修', '驗收-布丁'], '要留第二頁那筆')
  assert.doesNotMatch(formatVerifyColumn(verifyRows(issues, NOW)), /#901/)
  assert.equal(calls.filter(p => p.includes('/issues/901/comments')).length, 1)
})

test('#4646 名字裡有 | 不打壞表格：輸出才跳脫，標籤與指定留言照原名對得上', () => {
  const rows = verifyRows([issue(1401, ['狀態-等驗收', '驗收-a|b'], [assign('a|b', '2026-12-16T11:00:00Z')])], NOW)
  const line = formatVerifyColumn(rows).split('\n')[2]
  assert.equal(line, '| a\\|b | #1401（剩 5 小時） |')
  assert.equal(line.split(/(?<!\\)\|/).slice(1, -1).length, 2)
  const tail = formatVerifyColumn(verifyRows([issue(1402, ['狀態-等驗收', '驗收-c\\'], [assign('c\\', '2026-12-16T11:00:00Z')])], NOW)).split('\n')[2]
  assert.equal(tail, '| c\\\\ | #1402（剩 5 小時） |')
})

test('#4646 認指定的規則只有一份：verify-board 不另寫指定留言格式、驗收標籤前綴與 6 小時', () => {
  const src = read('.github/scripts/verify-board.mjs')
  assert.match(src, /import \{[^}]*\bverifyState\b[^}]*\} from '\.\/issue-status\.mjs'/)
  assert.doesNotMatch(src, /指定驗收人：|['"`]驗收-|VERIFY_HOURS|21600000|21_600_000|3600_000|60 \* 60/)
})
