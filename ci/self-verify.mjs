import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'

export const SELF_VERIFY_RESULTS = Object.freeze(['過', '沒過', '部分'])

const LOG_LINE = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z (?:info|warn|error) (?:\[[^\]]+\] )*|\d{10,} )?\[自驗 #(\d+)\] (.+?) (過|沒過|部分)$/
const CHECK_ITEM = /^- \[( |x|X)\] #(\d+) (.+)$/

export function parseSelfVerifyLog(text) {
  const entries = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = LOG_LINE.exec(raw.trim())
    if (m) entries.push({ issue: Number(m[1]), item: m[2].trim(), result: m[3] })
  }
  return entries
}

export function parseVerifyChecklist(body) {
  const items = []
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const m = CHECK_ITEM.exec(raw.trim())
    if (m) items.push({ done: m[1] !== ' ', issue: Number(m[2]), text: m[3].trim(), line: raw.trim() })
  }
  return items
}

export function tickableItems(checklistBody, logText) {
  const items = parseVerifyChecklist(checklistBody).filter(item => !item.done)
  const entries = parseSelfVerifyLog(logText).map(entry => ({
    ...entry,
    matches: items.flatMap((item, index) =>
      entry.item !== '' && entry.issue === item.issue && item.text.includes(entry.item) ? [index] : []),
  }))
  return items
    .filter((item, index) => {
      const last = entries.filter(entry => entry.matches.includes(index)).at(-1)
      return last?.result === '過' && last.matches.length === 1
    })
    .map(item => ({ issue: item.issue, text: item.text, line: item.line }))
}

export function renderTickable(rows) {
  if (!rows.length) return '沒有可以自動勾掉的項目。'
  return [`可以自動勾掉 ${rows.length} 項：`, ...rows.map(r => `- [x] #${r.issue} ${r.text}`)].join('\n')
}

if (isMainScript(import.meta.url)) {
  const [checklistPath, ...logPaths] = process.argv.slice(2)
  if (!checklistPath || !logPaths.length) {
    console.error('用法：node ci/self-verify.mjs <真機驗收清單.md> <log 檔> [更多 log 檔]')
    process.exitCode = 1
  } else {
    try {
      const checklist = fs.readFileSync(checklistPath, 'utf8')
      const logs = logPaths.map(p => fs.readFileSync(p, 'utf8')).join('\n')
      console.log(renderTickable(tickableItems(checklist, logs)))
    } catch (e) {
      console.error(`讀不到檔案，沒有勾任何項目：${e.message}`)
      process.exitCode = 1
    }
  }
}
