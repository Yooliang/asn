import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'

export const SELF_VERIFY_RESULTS = Object.freeze(['過', '沒過', '部分'])
export const MIN_SELF_VERIFY_ITEM_CHARS = 4

const LOG_PREFIX = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+(?:info|warn|error)\s+(?:\[(?!自驗)[^\]]+\]\s+)*|\d{10,}\s+)?/
const LOG_LINE = /^\[自驗\s+#(\d+)\]\s+(\S(?:.*?\S)?)\s+(過|沒過|部分)$/
const CHECK_ITEM = /^- \[( |x|X)\] #(\d+) (.+)$/

function normalizeSpaces(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

function stripLogPrefix(raw) {
  const trimmed = String(raw ?? '').trim()
  return trimmed.replace(LOG_PREFIX, '')
}

export function parseSelfVerifyLog(text) {
  const entries = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = LOG_LINE.exec(stripLogPrefix(raw))
    if (m) entries.push({ issue: Number(m[1]), item: normalizeSpaces(m[2]), result: m[3] })
  }
  return entries
}

export function malformedSelfVerifyLines(text) {
  const lines = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const stripped = stripLogPrefix(raw)
    if (stripped.startsWith('[自驗') && !LOG_LINE.test(stripped)) lines.push(raw.trim())
  }
  return lines
}

export function parseVerifyChecklist(body) {
  const items = []
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const m = CHECK_ITEM.exec(raw.trim())
    if (m) items.push({ done: m[1] !== ' ', issue: Number(m[2]), text: normalizeSpaces(m[3]), line: raw.trim() })
  }
  return items
}

export function tickableItems(checklistBody, logText) {
  const parsed = parseVerifyChecklist(checklistBody)
  const doneKeys = new Set(parsed.filter(item => item.done).map(item => `${item.issue}\n${item.text}`))
  const seen = new Set()
  const items = parsed.filter(item => {
    if (item.done) return false
    const key = `${item.issue}\n${item.text}`
    if (doneKeys.has(key) || seen.has(key)) return false
    seen.add(key)
    return true
  })
  const entries = parseSelfVerifyLog(logText).map(entry => ({
    ...entry,
    matches: items.flatMap((item, index) =>
      entry.issue === item.issue && item.text.includes(entry.item) ? [index] : []),
  }))
  return items
    .filter((item, index) => {
      const last = entries.filter(entry => entry.matches.includes(index)).at(-1)
      return (
        last?.result === '過' &&
        last.item.replace(/\s/g, '').length >= MIN_SELF_VERIFY_ITEM_CHARS &&
        last.matches.length === 1
      )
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
    console.error('用法：node ci/self-verify.mjs <真機驗收清單.md> <log 檔> [更多 log 檔，照時間先後排，後面的結果覆蓋前面的]')
    process.exitCode = 1
  } else {
    try {
      const checklist = fs.readFileSync(checklistPath, 'utf8')
      const logs = logPaths.map(p => fs.readFileSync(p, 'utf8')).join('\n')
      const malformed = malformedSelfVerifyLines(logs)
      if (malformed.length) {
        console.error(`有 ${malformed.length} 行自驗 log 格式不對，沒有勾任何項目：\n${malformed.join('\n')}`)
        process.exitCode = 1
      } else if (!parseSelfVerifyLog(logs).length) {
        console.error('log 裡一筆自驗紀錄都解析不到，沒有勾任何項目；請確認 log 檔與「[自驗 #單號] 項目 結果」格式。')
        process.exitCode = 1
      } else {
        console.log(renderTickable(tickableItems(checklist, logs)))
      }
    } catch (e) {
      console.error(`讀不到檔案，沒有勾任何項目：${e.message}`)
      process.exitCode = 1
    }
  }
}
