import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'

export const SELF_VERIFY_RESULTS = Object.freeze(['過', '沒過', '部分'])
export const MIN_SELF_VERIFY_ITEM_CHARS = 4

const LOG_PREFIX = /^(?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(?:info|warn|error)\s+(?:\[(?!自驗)[^\]]+\]\s+)*|(\d{10,})\s+)?/
const LOG_LINE = /^\[自驗\s+#(\d+)\]\s+(\S(?:.*?\S)?)\s+(過|沒過|部分)$/
const CHECK_ITEM = /^- \[( |x|X)\] #(\d+) (.+)$/

function normalizeSpaces(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

const SINCE_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

export function parseSince(text) {
  const value = String(text ?? '').trim()
  const at = SINCE_FORMAT.test(value) ? Date.parse(value) : NaN
  return Number.isNaN(at) ? null : at
}

function splitLogLine(raw) {
  const trimmed = String(raw ?? '').trim()
  const m = LOG_PREFIX.exec(trimmed)
  const at = m[1] ? Date.parse(m[1]) : m[2] ? Number(m[2]) : null
  return { rest: trimmed.slice(m[0].length), at }
}

const inWindow = (at, since) => since == null || (at != null && at >= since)

function stripLogPrefix(raw) {
  return splitLogLine(raw).rest
}

export function parseSelfVerifyLog(text, since = null) {
  const entries = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const { rest, at } = splitLogLine(raw)
    const m = LOG_LINE.exec(rest)
    if (m && inWindow(at, since)) entries.push({ issue: Number(m[1]), item: normalizeSpaces(m[2]), result: m[3] })
  }
  return entries
}

export function malformedSelfVerifyLines(text, since = null) {
  const lines = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const { rest, at } = splitLogLine(raw)
    const outside = since != null && at != null && at < since
    if (rest.startsWith('[自驗') && !LOG_LINE.test(rest) && !outside) lines.push(raw.trim())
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

export function tickableItems(checklistBody, logText, since = null) {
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
  const entries = parseSelfVerifyLog(logText, since).map(entry => ({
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
  const args = process.argv.slice(2)
  const flag = args.indexOf('--since')
  const sinceText = flag >= 0 ? args.splice(flag, 2)[1] : undefined
  const since = parseSince(sinceText)
  const [checklistPath, ...logPaths] = args
  if (since == null) {
    console.error('必須用 --since 給起算時間（含時區，例如 2026-12-16T11:29:22Z 或 2026-12-16T19:29:22+08:00）：只認這個時間之後寫的自驗行，舊版或更早的紀錄不勾；沒有給或格式不對，沒有勾任何項目。')
    process.exitCode = 1
  } else if (!checklistPath || !logPaths.length) {
    console.error('用法：node ci/self-verify.mjs --since <起算時間> <真機驗收清單.md> <log 檔> [更多 log 檔，照時間先後排，後面的結果覆蓋前面的]')
    process.exitCode = 1
  } else {
    try {
      const checklist = fs.readFileSync(checklistPath, 'utf8')
      const logs = logPaths.map(p => fs.readFileSync(p, 'utf8')).join('\n')
      const malformed = malformedSelfVerifyLines(logs, since)
      if (malformed.length) {
        console.error(`有 ${malformed.length} 行自驗 log 格式不對，沒有勾任何項目：\n${malformed.join('\n')}`)
        process.exitCode = 1
      } else if (!parseSelfVerifyLog(logs, since).length) {
        console.error('起算時間之後，log 裡一筆自驗紀錄都解析不到，沒有勾任何項目；請確認 log 檔、起算時間與「[自驗 #單號] 項目 結果」格式（沒有時間的行也不算）。')
        process.exitCode = 1
      } else {
        console.log(renderTickable(tickableItems(checklist, logs, since)))
      }
    } catch (e) {
      console.error(`讀不到檔案，沒有勾任何項目：${e.message}`)
      process.exitCode = 1
    }
  }
}
