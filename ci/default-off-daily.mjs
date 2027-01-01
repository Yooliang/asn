import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'

export const DOC = 'docs/預設關開關.md'
export const REPO = 'Yooliang/asn'
export const HEAD = '| 開關 | 種類 | 預設 | 在哪裡讀 | 負責打開的單 | 怎麼退回 |'
export const BOT = 'github-actions[bot]'
const PAGE = 100

export function tableRows(doc, heading) {
  const lines = doc.split(/\r?\n/).map(l => l.trimEnd())
  const at = lines.indexOf(`## ${heading}`)
  if (at < 0) throw new Error(`找不到「${heading}」一節`)
  const rows = []
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith('## ')) break
    if (!line.startsWith('|') || /^\|\s*(?:開關|名字)\s*\|/.test(line) || /^\|[-|\s]+\|$/.test(line)) continue
    if (!line.startsWith('| `') || !line.endsWith(' |')) { rows.push({ name: null, line, cells: [] }); continue }
    const cells = line.slice(1, -1).split(' | ').map(c => c.trim())
    rows.push({ name: cells[0].replace(/^`|`$/g, ''), cells })
  }
  return rows
}

export function ownersIn(doc) {
  if (!doc.split(/\r?\n/).some(l => l.trimEnd() === HEAD)) throw new Error(`「開關」表的表頭不是「${HEAD}」`)
  return tableRows(doc, '開關').map(({ name, line, cells }) => {
    const issue = Number(cells[4]?.match(/^#(\d+)$/)?.[1])
    if (cells.length !== 6 || !issue) throw new Error(`「開關」表有一列讀不出負責打開的單：${name ?? line}`)
    return { flag: name, issue }
  })
}

const listed = names => names.map(n => `\`${n}\``).join('、')
const markOf = names => `<!-- default-off-daily: ${names.join(' ')} -->`
const markedIn = body => body?.match(/^<!-- default-off-daily: ([^\n]*) -->\s*$/m)?.[1].split(' ') ?? []

export const reminder = names => `${markOf(names)}
【開關還沒打開】這張單已經關了，但它負責打開的開關，程式裡的預設還是關：${listed(names)}。

擇一處理，都是改 \`${DOC}\`：
- 已經打開、程式不再判斷它：刪掉那一列。
- 還要打開：把「負責打開的單」換成一張還開著的單。
- 功能已經上線，只是靠這個設定運作，或決定不打開：移到「不是開關」那張表，寫清楚沒設時哪個功能不能用。

這則由每天的排程寫，同一張單關一次只提醒一次。`

function remindedSince(issue, closedAt, api) {
  const names = new Set()
  for (let page = 1; ; page++) {
    const batch = api(`repos/${REPO}/issues/${issue}/comments?since=${closedAt}&per_page=${PAGE}&page=${page}`)
    for (const c of batch) if (c.user?.login === BOT && c.created_at >= closedAt) for (const n of markedIn(c.body)) names.add(n)
    if (batch.length < PAGE) return names
  }
}

export function inspect(owners, api) {
  const byIssue = new Map()
  for (const { flag, issue } of owners) byIssue.set(issue, [...(byIssue.get(issue) ?? []), flag])
  const stale = []
  const wrong = []
  for (const [issue, names] of byIssue) {
    const t = api(`repos/${REPO}/issues/${issue}`)
    if (t === null) wrong.push({ issue, names, why: '查無此單' })
    else if (t.pull_request) wrong.push({ issue, names, why: '是合併請求，不是單' })
    else if (t.state === 'closed') {
      const done = remindedSince(issue, t.closed_at, api)
      stale.push({ issue, names, fresh: names.filter(n => !done.has(n)) })
    } else if (t.state !== 'open') throw new Error(`#${issue} 的狀態讀不懂：${t.state}`)
  }
  return { stale, wrong }
}

const reasonOf = e => String(e.stderr || e.message || e).trim().slice(0, 300)

export function run({ readDoc, api, say }) {
  let owners
  try {
    owners = ownersIn(readDoc())
  } catch (e) {
    return { code: 1, text: `【預設關開關】登記表讀不懂，這次沒有檢查：${reasonOf(e)}` }
  }
  let result
  try {
    result = inspect(owners, api)
  } catch (e) {
    return { code: 3, text: `【預設關開關】向 GitHub 查單的狀態失敗，這次沒有查完，不代表沒問題：${reasonOf(e)}` }
  }
  const { stale, wrong } = result
  const lines = [`【預設關開關】查了 ${owners.length} 個開關：負責的單已關、預設還是關的 ${stale.flatMap(s => s.names).length} 個，單號寫錯的 ${wrong.flatMap(w => w.names).length} 個。`]
  let failed = false
  for (const { issue, names, fresh } of stale) {
    let note = '先前已在單上提醒過'
    if (fresh.length && !say) note = '這次只列出，沒有留言'
    else if (fresh.length) {
      try {
        say(issue, reminder(fresh))
        note = '已在單上留言提醒'
      } catch (e) {
        failed = true
        note = `留言失敗：${reasonOf(e)}`
      }
    }
    lines.push(`- ${listed(names)}：負責的 #${issue} 已經關了（${note}）`)
  }
  for (const { issue, names, why } of wrong) lines.push(`- ${listed(names)}：負責的 #${issue} ${why}，${DOC} 要改`)
  return { code: failed ? 3 : wrong.length ? 1 : 0, text: lines.join('\n') }
}

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 1 << 26, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] })

export function ghGet(route, call = gh) {
  try {
    return JSON.parse(call(['api', route]))
  } catch (e) {
    if (/HTTP (?:404|410)\b/.test(String(e.stderr))) return null
    throw e
  }
}

const ghSay = (issue, body) => gh(['api', `repos/${REPO}/issues/${issue}/comments`, '-F', 'body=@-'], body)

if (isMainScript(import.meta.url)) {
  const { code, text } = run({
    readDoc: () => fs.readFileSync(path.join(repoRoot, DOC), 'utf8'),
    api: ghGet,
    say: process.argv.includes('--comment') ? ghSay : null,
  })
  console.log(text)
  process.exitCode = code
}
