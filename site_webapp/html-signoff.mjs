import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { isVendorPath, listFiles } from '../build/lib/scan-files.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export const SIGNOFF_FILE = path.join(here, 'html-signoff.json')
export const SCAN_DIR = 'app/ui'
export const SCAN_EXT = Object.freeze(['.mjs', '.js', '.cjs', '.html'])
export const SIGNED_RE = /^\S(?:.*\S)?\s+\d{4}-\d{2}-\d{2}$/

const SINKS = Object.freeze([
  /\bv-html\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g,
  /[\w$?.[\]]*\.(?:inner|outer)HTML\s*\+?=(?!=)[^;\n]*/g,
  /[\w$?.[\]]*\.insertAdjacentHTML\s*\([^;\n]*/g,
])

export const isCommentLine = line => /^\s*(?:\/\/|\/\*|\*)/.test(line)

export const sinksInText = text => {
  const found = []
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    if (isCommentLine(line)) return
    const hits = SINKS.flatMap(re => [...line.matchAll(re)].map(m => ({ at: m.index, snippet: m[0].trim() })))
    for (const h of hits.sort((a, b) => a.at - b.at)) found.push({ line: i + 1, snippet: h.snippet })
  })
  return found
}

export const numberSinks = rows => {
  const seen = new Map()
  return rows.map(r => {
    const key = `${r.file}\n${r.snippet}`
    const nth = (seen.get(key) ?? 0) + 1
    seen.set(key, nth)
    return { file: r.file, line: r.line, snippet: r.snippet, nth }
  })
}

export const scanHtmlSinks = (repo = repoRoot) => {
  const dir = path.join(repo, SCAN_DIR)
  const files = listFiles(dir)
    .map(f => path.relative(dir, f))
    .filter(rel => !isVendorPath(rel) && SCAN_EXT.includes(path.extname(rel)))
    .map(rel => rel.split(path.sep).join('/'))
    .sort()
  return numberSinks(files.flatMap(rel => sinksInText(fs.readFileSync(path.join(dir, rel), 'utf8')).map(s => ({ file: `${SCAN_DIR}/${rel}`, ...s }))))
}

export const readSignoff = (file = SIGNOFF_FILE) => JSON.parse(fs.readFileSync(file, 'utf8'))

const keyOf = e => `${e.file}\n${e.snippet}\n${e.nth}`
const where = e => `${e.file}（約第 ${e.line} 行）「${e.snippet}」${e.nth > 1 ? `第 ${e.nth} 個` : ''}`

export const entryShapeProblems = list => {
  if (!list || !Array.isArray(list.entries)) return ['簽核清單要有 entries 陣列']
  const bad = []
  list.entries.forEach((e, i) => {
    const ok = e && typeof e.file === 'string' && typeof e.snippet === 'string' && e.snippet && Number.isInteger(e.nth) && e.nth >= 1 && Number.isInteger(e.line) && typeof e.signed === 'string'
    if (!ok) bad.push(`簽核清單第 ${i + 1} 筆欄位不齊（要有 file、line、snippet、nth、signed）`)
  })
  const keys = list.entries.map(keyOf)
  for (const k of new Set(keys.filter((k, i) => keys.indexOf(k) !== i))) bad.push(`簽核清單同一處登記了兩次：${k.split('\n').join('、')}`)
  return bad
}

export const compareSignoff = (list, scan) => {
  const shape = entryShapeProblems(list)
  if (shape.length) return shape
  const listed = new Map(list.entries.map(e => [keyOf(e), e]))
  const now = new Map(scan.map(e => [keyOf(e), e]))
  const extra = scan.filter(e => !listed.has(keyOf(e)))
  const missing = list.entries.filter(e => !now.has(keyOf(e)))
  const problems = []
  const paired = new Set()
  for (const m of missing) {
    const x = extra.find(e => !paired.has(e) && e.file === m.file && e.line === m.line)
    if (x) {
      paired.add(x)
      problems.push(`片段不同：${m.file} 第 ${m.line} 行，清單記的是「${m.snippet}」，現在是「${x.snippet}」`)
    } else {
      problems.push(`少一處（清單有、畫面裡已經沒有）：${where(m)}`)
    }
  }
  for (const x of extra) if (!paired.has(x)) problems.push(`多一處沒登記：${where(x)}`)
  return problems
}

export const unsignedEntries = list => (list?.entries ?? []).filter(e => !SIGNED_RE.test(e.signed ?? '')).map(e => `${e.signed ? '簽核格式不對（要寫「名字 年-月-日」）' : '還沒簽'}：${where(e)}`)

export const refreshSignoff = (list, scan) => {
  const old = new Map((list?.entries ?? []).map(e => [keyOf(e), e.signed]))
  return { entries: scan.map(e => ({ file: e.file, line: e.line, snippet: e.snippet, nth: e.nth, signed: old.get(keyOf(e)) ?? '' })) }
}

export const signoffText = list => `${JSON.stringify(list, null, 2)}\n`

if (isMainScript(import.meta.url)) {
  const scan = scanHtmlSinks()
  if (process.argv.includes('--write')) {
    const before = fs.existsSync(SIGNOFF_FILE) ? readSignoff() : { entries: [] }
    const next = refreshSignoff(before, scan)
    fs.writeFileSync(SIGNOFF_FILE, signoffText(next))
    console.log(`簽核清單已照當下掃描改寫：${next.entries.length} 處，其中 ${unsignedEntries(next).length} 處還沒簽`)
  } else {
    const problems = compareSignoff(readSignoff(), scan)
    for (const p of problems) console.error(p)
    console.log(problems.length ? `簽核清單和畫面不一致（${problems.length} 項）` : `簽核清單和畫面一致：${scan.length} 處`)
    process.exitCode = problems.length ? 1 : 0
  }
}
