import fs from 'node:fs'
import path from 'node:path'
import { root } from '../build/lib/root.mjs'

export const ALLOWLIST = path.join(root, 'test', 'golden', 'chinese-allowlist.json')
export const ALLOWLIST_GIT = 'app/test/golden/chinese-allowlist.json'

export function readAllowlist(file = ALLOWLIST) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).entries
}

const keyOf = e => `${e.file}\n${e.text}`

export function allowlistShapeErrors(entries) {
  const errors = []
  const seen = new Set()
  let prev = ''
  for (const [i, e] of entries.entries()) {
    if (!e.file || !e.text?.trim()) errors.push(`第 ${i + 1} 筆要寫 file 與 text（整行字串內容）`)
    if (!e.reason?.trim()) errors.push(`${e.file}「${e.text}」要寫 reason（為什麼刻意保留）`)
    if (seen.has(keyOf(e))) errors.push(`${e.file}「${e.text}」重複登記`)
    seen.add(keyOf(e))
    if (keyOf(e) < prev) errors.push('白名單要照 file、text 排序')
    prev = keyOf(e)
  }
  return errors
}

export function excludeAllowlisted(file, lines, entries) {
  const rest = [...lines]
  const errors = []
  for (const e of entries.filter(x => x.file === file)) {
    const at = rest.indexOf(e.text)
    if (at < 0) errors.push(`${file}「${e.text}」白名單有登記、程式裡已經沒有這一行，請把這筆拿掉`)
    else rest.splice(at, 1)
  }
  return { lines: rest, errors }
}

export function applyAllowlist(entries, linesByFile, scope) {
  const files = {}
  const errors = [...allowlistShapeErrors(entries)]
  for (const e of entries) {
    if (scope(e.file) && !(e.file in linesByFile)) {
      errors.push(`${e.file}「${e.text}」白名單有登記、程式裡已經沒有這一行，請把這筆拿掉`)
    }
  }
  for (const [file, lines] of Object.entries(linesByFile)) {
    const { lines: rest, errors: fileErrors } = excludeAllowlisted(file, lines, entries)
    errors.push(...fileErrors)
    if (rest.length > 0) files[file] = rest.length
  }
  return { files, errors }
}

export const addedAllowlistEntries = (base, head) => {
  const before = new Set(base.map(keyOf))
  return head.filter(e => !before.has(keyOf(e)))
}

export function allowlistBaselineErrors(baseEntries, headEntries, baseBaseline, headBaseline) {
  const removed = addedAllowlistEntries(headEntries, baseEntries)
  const added = []
  for (const e of addedAllowlistEntries(baseEntries, headEntries)) {
    const moved = removed.findIndex(r => r.text === e.text)
    if (moved >= 0) removed.splice(moved, 1)
    else added.push(e)
  }
  const netByFile = {}
  for (const e of added) netByFile[e.file] = (netByFile[e.file] ?? 0) + 1
  for (const e of removed) netByFile[e.file] = (netByFile[e.file] ?? 0) - 1
  return Object.entries(netByFile)
    .filter(([, n]) => n > 0)
    .filter(([file, n]) => (headBaseline[file] ?? 0) > (baseBaseline[file] ?? 0) - n)
    .map(([file, n]) => `${file} 白名單淨多加 ${n} 筆，基準要同一張 PR 降下來（基準 ${baseBaseline[file] ?? 0} → ${headBaseline[file] ?? 0}，至少降 ${n}），並在 PR 說明寫理由`)
}
