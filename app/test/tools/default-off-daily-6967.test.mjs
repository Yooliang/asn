import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOT, DOC, ghGet, HEAD, ownersIn, reminder, run } from '../../../ci/default-off-daily.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const FLOWS = path.join(ROOT, '.github/workflows')
const FLOW = 'asn-default-off-daily.yml'
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')

const row = (name, issue) => `| \`${name}\` | Worker 環境變數 | 關：不能用 | \`cloudflare/x.js\` | ${issue} | 刪掉 |`
const docOf = (...rows) => ['# 表', '', '## 開關', '', HEAD, '|---|---|---|---|---|---|', ...rows, '', '## 不是開關', '', '| 名字 | 種類 | 是什麼 |', '|---|---|---|', '| `URL` | 設定 | 網址 |', ''].join('\n')

const CLOSED_AT = '2026-12-20T00:00:00Z'
const closed = { state: 'closed', closed_at: CLOSED_AT }
const note = (names, created_at = '2026-12-21T17:10:00Z', login = BOT) => ({ user: { login }, created_at, body: reminder(names) })

function github(issues, comments = {}) {
  const asked = []
  const api = route => {
    asked.push(route)
    const [, issue, list] = route.match(/^repos\/Yooliang\/asn\/issues\/(\d+)(\/comments\?.*)?$/)
    if (!list) return issues[issue] ?? null
    const q = new URLSearchParams(list.split('?')[1])
    const size = Number(q.get('per_page'))
    const all = (comments[issue] ?? []).filter(c => c.created_at >= q.get('since'))
    return all.slice((Number(q.get('page')) - 1) * size, Number(q.get('page')) * size)
  }
  return { api, asked }
}

function check(doc, { api }, failSay = null) {
  const said = []
  const say = (issue, body) => { if (failSay?.(issue)) throw new Error('HTTP 403'); said.push({ issue, body }) }
  return { ...run({ readDoc: () => doc, api, say }), said }
}

test('#6967 單已關的列出開關名與單號並在那張單提醒，單還開著的不列', () => {
  const r = check(docOf(row('OLD_A', '#2'), row('LIVE', '#1'), row('OLD_B', '#2')), github({ 1: { state: 'open' }, 2: closed }))
  assert.equal(r.code, 0)
  assert.match(r.text, /查了 3 個開關：負責的單已關、預設還是關的 2 個/)
  assert.match(r.text, /`OLD_A`、`OLD_B`：負責的 #2 已經關了（已在單上留言提醒）/)
  assert.ok(!r.text.includes('LIVE'))
  assert.deepEqual(r.said, [{ issue: 2, body: reminder(['OLD_A', 'OLD_B']) }])
})

test('#6967 全部還開著：不留言，也講明查了幾個', () => {
  const r = check(docOf(row('LIVE', '#1')), github({ 1: { state: 'open' } }))
  assert.deepEqual([r.code, r.said.length], [0, 0])
  assert.match(r.text, /查了 1 個開關：負責的單已關、預設還是關的 0 個/)
})

test('#6967 同一張單關一次只提醒一次：隔天不重複，但摘要照樣列；表上少一個也不重複，多一個只提醒新的', () => {
  const gh = github({ 2: closed }, { 2: [note(['A', 'B'])] })
  const again = check(docOf(row('A', '#2'), row('B', '#2')), gh)
  assert.deepEqual([again.code, again.said.length], [0, 0])
  assert.match(again.text, /`A`、`B`：負責的 #2 已經關了（先前已在單上提醒過）/)
  assert.equal(check(docOf(row('B', '#2')), gh).said.length, 0)
  assert.deepEqual(check(docOf(row('A', '#2'), row('C', '#2')), gh).said, [{ issue: 2, body: reminder(['C']) }])
})

test('#6967 重開後又關上會再提醒；別人貼一樣的字不會讓提醒消失', () => {
  const doc = docOf(row('A', '#2'))
  assert.equal(check(doc, github({ 2: closed }, { 2: [note(['A'], '2026-12-19T00:00:00Z')] })).said.length, 1)
  assert.equal(check(doc, github({ 2: closed }, { 2: [note(['A'], undefined, 'someone')] })).said.length, 1)
})

test('#6967 改過舊留言會被 since 帶回來，只認留言建立的時間', () => {
  const old = note(['A'], '2026-12-19T00:00:00Z')
  const api = route => (route.includes('/comments') ? [old] : closed)
  assert.equal(check(docOf(row('A', '#2')), { api }).said.length, 1)
})

test('#6967 留言超過一百則會翻頁，提醒在第二頁也認得', () => {
  const chat = Array.from({ length: 100 }, () => ({ user: { login: 'someone' }, created_at: '2026-12-21T00:00:00Z', body: '討論' }))
  const gh = github({ 2: closed }, { 2: [...chat, note(['A'])] })
  assert.equal(check(docOf(row('A', '#2')), gh).said.length, 0)
  assert.equal(gh.asked.filter(u => u.includes('/comments')).length, 2)
})

test('#6967 登記表格式壞掉會紅，不當成沒事，也不去問 GitHub', () => {
  const good = docOf(row('A', '#2'))
  const broken = {
    沒有這一節: good.replace('## 開關', '## 旗標'),
    表頭換了欄位: good.replace(HEAD, HEAD.replace('負責打開的單', '誰負責')),
    整張表不見: '',
    單號空白: good.replace('| #2 |', '|  |'),
    單號不是單號: good.replace('| #2 |', '| 之後再說 |'),
    寫了兩張單: good.replace('| #2 |', '| #2、#3 |'),
    少一欄: good.replace(' | 刪掉 |', ' |'),
    名字沒有反引號: good.replace('| `A` |', '| A |'),
  }
  for (const [why, doc] of Object.entries(broken)) {
    assert.ok(doc !== good, why)
    const gh = github({ 2: { state: 'open' } })
    const r = check(doc, gh)
    assert.equal(r.code, 1, why)
    assert.match(r.text, /登記表讀不懂，這次沒有檢查/, why)
    assert.equal(gh.asked.length, 0, why)
  }
  assert.equal(run({ readDoc: () => { throw new Error('ENOENT') }, api: null, say: null }).code, 1)
})

test('#6967 負責的單查無此單，或其實是合併請求：會紅並點名，不在那裡留言', () => {
  const r = check(docOf(row('A', '#8'), row('B', '#9')), github({ 9: { ...closed, pull_request: {} } }))
  assert.deepEqual([r.code, r.said.length], [1, 0])
  assert.match(r.text, /`A`：負責的 #8 查無此單/)
  assert.match(r.text, /`B`：負責的 #9 是合併請求/)
})

test('#6967 連不上 GitHub：講明沒有查完、不代表沒問題，用另一個結束碼，一則留言都不發', () => {
  const doc = docOf(row('A', '#2'), row('B', '#3'))
  const api = route => { if (route.includes('issues/3')) throw new Error('connect ECONNREFUSED'); return route.includes('/comments') ? [] : closed }
  const r = check(doc, { api })
  assert.deepEqual([r.code, r.said.length], [3, 0])
  assert.match(r.text, /沒有查完，不代表沒問題：connect ECONNREFUSED/)
  assert.equal(check(doc, { api: () => ({ message: 'x' }) }).code, 3)
})

test('#6967 留言失敗會紅並寫原因，其他單照樣提醒', () => {
  const r = check(docOf(row('A', '#2'), row('B', '#3')), github({ 2: closed, 3: closed }), issue => issue === 2)
  assert.equal(r.code, 3)
  assert.match(r.text, /`A`：負責的 #2 已經關了（留言失敗：HTTP 403）/)
  assert.deepEqual(r.said.map(s => s.issue), [3])
})

test('#6967 沒加留言選項就只列出，講明沒有留言', () => {
  const r = run({ readDoc: () => docOf(row('A', '#2')), api: github({ 2: closed }).api, say: null })
  assert.equal(r.code, 0)
  assert.match(r.text, /這次只列出，沒有留言/)
})

test('#6967 只有 404、410 算查無此單；被限流或伺服器錯誤都往外丟', () => {
  const fail = stderr => () => { throw Object.assign(new Error('gh'), { stderr }) }
  assert.equal(ghGet('x', fail('gh: Not Found (HTTP 404)')), null)
  assert.equal(ghGet('x', fail('gh: This issue was deleted (HTTP 410)')), null)
  assert.throws(() => ghGet('x', fail('gh: API rate limit exceeded (HTTP 403)')))
  assert.throws(() => ghGet('x', fail('gh: HTTP 502')))
  assert.deepEqual(ghGet('x', args => JSON.stringify(args)), ['api', 'x'])
})

test('#6967 主線真的那份登記表讀得出每一列負責的單', () => {
  const owners = ownersIn(read(DOC))
  assert.ok(owners.map(o => o.flag).includes('ASN_LINK_ENABLED'))
  assert.ok(owners.every(o => o.issue > 0))
})

test('#6967 排程：只在每天的排程跑，權限只有讀內容與寫單，結束碼不被吞掉', () => {
  const users = fs.readdirSync(FLOWS).filter(f => fs.readFileSync(path.join(FLOWS, f), 'utf8').includes('default-off-daily.mjs'))
  assert.deepEqual(users, [FLOW])
  const text = read(`.github/workflows/${FLOW}`)
  assert.match(text, /\non:\n  schedule:\n    - cron: '10 17 \* \* \*'\n  workflow_dispatch:\n\npermissions:\n  contents: read\n  issues: write\n\n/)
  assert.equal(text.match(/permissions:/g).length, 1)
  assert.ok(text.includes('persist-credentials: false'))
  assert.ok(!text.includes('secrets.'))
  const lines = text.split('\n').map(l => l.trim())
  const at = lines.indexOf('text="$(node ci/default-off-daily.mjs --comment)"')
  assert.ok(at > 0 && lines.indexOf('set +e') > 0 && lines.indexOf('set +e') < at)
  assert.deepEqual(lines.slice(at + 1, at + 5), ['code=$?', 'echo "$text"', 'echo "$text" >> "$GITHUB_STEP_SUMMARY"', 'exit "$code"'])
  assert.ok(!lines.some(l => /^set\s+-[a-z]*e/.test(l)))
})
