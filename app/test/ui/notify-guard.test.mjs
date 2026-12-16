import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const UI = path.join(APP, 'ui')
const BYPASS = path.join(APP, 'test/golden/notify-bypass.json')
const UNUSED = path.join(APP, 'test/golden/notify-unused.json')
const rel = p => path.relative(APP, p).split(path.sep).join('/')

const UNDERLYING = ['ui/lib/status/bar-status.mjs', 'ui/lib/notice/banner-host.mjs', 'ui/lib/notice/notice-d-store.mjs']
const ALLOWED = new Set(['ui/lib/notice/notify-sinks.mjs', 'ui/lib/notice/notify.mjs', 'ui/lib/notice/banner-host.mjs', 'ui/lib/notice/message-table.mjs', 'ui/lib/notice/notice-d-store.mjs'])
const TOAST_CALL = 'windowApi.showToast'

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const { name: fileName } = e
    if (fileName === 'vendor' || fileName === 'node_modules') continue
    const p = path.join(dir, fileName)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(mjs|js)$/.test(fileName)) out.push(p)
  }
  return out
}

export function importsOf(src) {
  return [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"`]([^'"`]+)['"`]/g)].map(m => m[1])
}

const DRAWING = {
  'ui/lib/status/bar-status.mjs': new Set(['createBarStatus', 'barRecordEntry', 'barView']),
  'ui/lib/notice/banner-host.mjs': new Set(['createBannerHost', 'bannerHost', 'AsnBannerHost']),
  'ui/lib/notice/notice-d-store.mjs': new Set(['createNoticeDStore']),
}

const PASS_THROUGH = {
  'ui/lib/status/bar-status.mjs': new Set(['BAR_PRIORITY_MIN', 'BAR_PRIORITY_MAX', 'BAR_PRIORITY', 'BAR_SECONDS_DEFAULT', 'failHoldMs', 'BAR_LONG_CHARS', 'BAR_RECORD_MAX_CHARS', 'clipRecord', 'BAR_TONES', 'isLongText', 'wantsRecord', 'barTextParts', 'normalizePriority', 'normalizeSeconds']),
  'ui/lib/notice/banner-host.mjs': new Set(['BANNER_CLOSE', 'bannerKind']),
  'ui/lib/notice/notice-d-store.mjs': new Set(['D_KEY', 'D_KEEP_MS', 'D_MAX', 'pruneEntries', 'readEntries']),
}

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'delete', 'void', 'in', 'instanceof', 'new', 'yield', 'await', 'else', 'do', 'of', 'throw', 'default', 'extends'])
const IDENT = String.raw`[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*`
const IDENT_RE = new RegExp(`^${IDENT}`, 'u')
const EXPORT_AT = String.raw`(?:^|(?<=[;{}]))[ \t]*export`
const CONTINUES_AFTER_WORD = new Set(['instanceof', 'in', 'typeof', 'void', 'delete', 'new', 'await', 'yield'])

function regexAllowed(prevChar, prevWord) {
  if (prevWord) return REGEX_AFTER_WORD.has(prevWord)
  return prevChar === '' || '([{,;:=!&|?+-*%<>^~'.includes(prevChar)
}

function stripComments(src) {
  let out = ''
  let quote = null
  let inRegex = false
  let regexClass = false
  const templateDepths = []
  let prevChar = ''
  let prevWord = ''
  let separated = false
  let dotRun = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const next = src[i + 1] ?? ''
    if (quote) {
      out += c
      if (c === '\\') {
        if (next) { out += next; i++ }
        continue
      }
      if (quote === '`' && c === '$' && next === '{') {
        out += next
        i++
        templateDepths.push(0)
        quote = null
        prevChar = '{'
        prevWord = ''
        separated = false
        continue
      }
      if (c === quote) { quote = null; prevChar = 'x'; prevWord = ''; separated = false }
      continue
    }
    if (inRegex) {
      out += c
      if (c === '\\') {
        if (next) { out += next; i++ }
        continue
      }
      if (c === '[') regexClass = true
      else if (c === ']') regexClass = false
      else if (c === '/' && !regexClass) { inRegex = false; prevChar = 'x'; prevWord = ''; separated = false }
      else if (c === '\n') inRegex = false
      continue
    }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++
      i--
      continue
    }
    if (c === '/' && next === '*') {
      out += ' '
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n'
        i++
      }
      i++
      separated = true
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; dotRun = 0; continue }
    if (c === '/' && (dotRun >= 3 || regexAllowed(prevChar, prevWord))) { inRegex = true; regexClass = false; out += c; dotRun = 0; continue }
    if (c === '{' && templateDepths.length) templateDepths[templateDepths.length - 1]++
    if (c === '}' && templateDepths.length) {
      if (templateDepths[templateDepths.length - 1] === 0) {
        templateDepths.pop()
        quote = '`'
        out += c
        prevChar = 'x'
        prevWord = ''
        separated = false
        dotRun = 0
        continue
      }
      templateDepths[templateDepths.length - 1]--
    }
    out += c
    if (/[\w$]/.test(c) || c.charCodeAt(0) > 127) {
      if (separated) prevWord = ''
      prevWord += c
      prevChar = 'x'
      separated = false
      dotRun = 0
    } else if (/\s/.test(c)) {
      separated = true
      dotRun = 0
    } else {
      if ((c === '+' || c === '-') && prevChar === c && !separated) prevChar = 'x'
      else prevChar = c
      prevWord = ''
      separated = false
      dotRun = c === '.' ? dotRun + 1 : 0
    }
  }
  return out
}

function splitClause(inner) {
  const parts = []
  let quote = null
  let start = 0
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
    } else if (c === "'" || c === '"') quote = c
    else if (c === ',') { parts.push(inner.slice(start, i)); start = i + 1 }
  }
  parts.push(inner.slice(start))
  return parts
}

function namedParts(part) {
  const m = new RegExp(String.raw`^\s*(?:(["'])([\s\S]*?)\1|(${IDENT}))(?:\s*\bas\b\s*(?:(["'])([\s\S]*?)\4|(${IDENT})))?\s*$`, 'u').exec(part)
  if (!m) return [part.trim().replace(/^['"`]|['"`]$/g, '')]
  const first = m[2] ?? m[3]
  const second = m[5] ?? m[6]
  return second === undefined ? [first] : [first, second]
}

function skipQuoted(src, start) {
  const quote = src[start]
  let i = start + 1
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') { i += 2; continue }
    if (quote === '`' && c === '$' && src[i + 1] === '{') {
      i += 2
      while (i < src.length) {
        i = expressionEnd(src, i)
        if (src[i] === ',') { i++; continue }
        break
      }
      if (src[i] === '}') i++
      continue
    }
    i++
    if (c === quote) break
    if (quote !== '`' && c === '\n') break
  }
  return i
}

function expressionEnd(src, start) {
  let i = start
  let depth = 0
  let prevChar = '='
  let prevWord = ''
  let separated = false
  let dotRun = 0
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"' || c === '`') { i = skipQuoted(src, i); prevChar = 'x'; prevWord = ''; separated = false; dotRun = 0; continue }
    if (c === '/' && (dotRun >= 3 || regexAllowed(prevChar, prevWord))) {
      i++
      let regexClass = false
      while (i < src.length && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === '[') regexClass = true
        else if (src[i] === ']') regexClass = false
        else if (src[i] === '/' && !regexClass) { i++; break }
        i++
      }
      while (/[\w$]/.test(src[i] ?? '')) i++
      prevChar = 'x'
      prevWord = ''
      separated = false
      dotRun = 0
      continue
    }
    if (depth === 0 && (c === ',' || c === ';' || c === ')' || c === ']' || c === '}')) return i
    if (depth === 0 && c === '\n') {
      let j = i + 1
      while (j < src.length && /\s/.test(src[j])) j++
      const ahead = src[j] ?? ''
      const aheadWord = /^[\w$]+/.exec(src.slice(j))?.[0] ?? ''
      const continues = CONTINUES_AFTER_WORD.has(prevWord) || (prevChar !== 'x' && '+-*/%&|^?:<>=!.,([{'.includes(prevChar)) || '.([`+-*/%&|^?:<>='.includes(ahead) || aheadWord === 'instanceof' || aheadWord === 'in'
      if (!continues) return i
      i++
      separated = true
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    i++
    if (/[\w$]/.test(c) || c.charCodeAt(0) > 127) {
      if (separated) prevWord = ''
      prevWord += c
      prevChar = 'x'
      separated = false
      dotRun = 0
    } else if (/\s/.test(c)) {
      separated = true
      dotRun = 0
    } else {
      if ((c === '+' || c === '-') && prevChar === c && !separated) prevChar = 'x'
      else prevChar = c
      prevWord = ''
      separated = false
      dotRun = c === '.' ? dotRun + 1 : 0
    }
  }
  return i
}

function patternNames(src, start) {
  const found = []
  let i = start
  const skipWs = () => { while (i < src.length && /\s/.test(src[i])) i++ }
  const parsePattern = () => {
    skipWs()
    if (src[i] === '{' || src[i] === '[') {
      const closer = src[i] === '{' ? '}' : ']'
      i++
      while (i < src.length) {
        const before = i
        skipWs()
        if (src[i] === closer) { i++; return }
        if (src[i] === ',') { i++; continue }
        if (src.startsWith('...', i)) { i += 3; parsePattern() }
        else if (closer === '}') {
          if (src[i] === "'" || src[i] === '"') {
            i = skipQuoted(src, i)
            skipWs()
            if (src[i] === ':') i++
            parsePattern()
          } else if (src[i] === '[') {
            i++
            while (i < src.length) {
              i = expressionEnd(src, i)
              if (src[i] === ',') { i++; continue }
              break
            }
            if (src[i] === ']') i++
            skipWs()
            if (src[i] === ':') i++
            parsePattern()
          } else {
            const prop = IDENT_RE.exec(src.slice(i))?.[0] ?? ''
            if (prop) {
              i += prop.length
              skipWs()
              if (src[i] === ':') { i++; parsePattern() }
              else found.push(prop)
            } else {
              const key = /^[^\s:,=}\]]+/.exec(src.slice(i))?.[0] ?? ''
              i += key.length
              skipWs()
              if (src[i] === ':') { i++; parsePattern() }
            }
          }
        } else parsePattern()
        skipWs()
        if (src[i] === '=') { i++; i = expressionEnd(src, i) }
        skipWs()
        if (src[i] === ',') i++
        if (i === before) i++
      }
      return
    }
    const bound = IDENT_RE.exec(src.slice(i))?.[0] ?? ''
    if (bound) { found.push(bound); i += bound.length }
  }
  parsePattern()
  return [found, i]
}

function declaratorNames(src, start) {
  const found = []
  let i = start
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++
    if (src[i] === '{' || src[i] === '[') {
      const [bound, end] = patternNames(src, i)
      found.push(...bound)
      i = end
    } else {
      const bound = IDENT_RE.exec(src.slice(i))?.[0] ?? ''
      if (!bound) break
      found.push(bound)
      i += bound.length
    }
    while (i < src.length && /[ \t]/.test(src[i])) i++
    if (src[i] === '=') { i++; i = expressionEnd(src, i) }
    while (i < src.length && /\s/.test(src[i])) i++
    if (src[i] !== ',') break
    i++
  }
  return found
}

export function underlyingExports(src) {
  const clean = stripComments(src)
  const entries = []
  let seq = 0
  const add = (at, shown) => { if (shown) entries.push([at, seq++, shown]) }
  for (const m of clean.matchAll(new RegExp(String.raw`${EXPORT_AT}\s+(?:async\s+)?(?:function\*?\s*|class\s+)(${IDENT})`, 'gmu'))) add(m.index, m[1])
  for (const m of clean.matchAll(new RegExp(String.raw`${EXPORT_AT}\s+(?:const|let|var)\s+`, 'gm'))) for (const shown of declaratorNames(clean, m.index + m[0].length)) add(m.index, shown)
  for (const m of clean.matchAll(new RegExp(String.raw`${EXPORT_AT}\s*\{([^}]*)\}`, 'gm'))) {
    for (const part of splitClause(m[1])) add(m.index, namedParts(part).at(-1))
  }
  const fallback = new RegExp(String.raw`${EXPORT_AT}\s+default\b`, 'm').exec(clean)
  if (fallback) add(fallback.index, 'default')
  const star = new RegExp(String.raw`${EXPORT_AT}\s*\*`, 'm').exec(clean)
  if (star) add(star.index, '*')
  return entries.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(e => e[2])
}

export function unclassifiedExports(src, targetPath) {
  return underlyingExports(src).filter(n => !DRAWING[targetPath].has(n) && !PASS_THROUGH[targetPath].has(n))
}

export function bypassImports(src, fromDir, targetPath) {
  const drawing = DRAWING[targetPath]
  if (!drawing) return false
  const hits = spec => spec.startsWith('.') && rel(path.resolve(fromDir, spec)) === targetPath
  const clean = stripComments(src)
  for (const m of clean.matchAll(new RegExp(String.raw`\b(?:import|export)\s*(\{[^}]*\}|\*(?:\s*as\s*${IDENT})?|${IDENT}(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s*${IDENT}))?)\s*from\s*['"\x60]([^'"\x60]+)['"\x60]`, 'gu'))) {
    if (!hits(m[2])) continue
    const named = /^\{([\s\S]*)\}$/.exec(m[1].trim())
    if (!named) return true
    const names = splitClause(named[1]).map(s => namedParts(s)[0]).filter(Boolean)
    if (names.some(n => drawing.has(n))) return true
  }
  for (const m of clean.matchAll(/\bimport\s*(?:\(\s*)?['"`]([^'"`]+)['"`]/g)) {
    if (hits(m[1])) return true
  }
  return false
}

export function scanBypass(files, read = f => fs.readFileSync(f, 'utf8')) {
  const found = Object.fromEntries([...UNDERLYING, TOAST_CALL].map(k => [k, []]))
  for (const f of files) {
    const r = rel(f)
    const src = read(f)
    const clean = stripComments(src)
    for (const spec of importsOf(clean)) {
      if (!spec.startsWith('.')) continue
      const target = rel(path.resolve(path.dirname(f), spec))
      if (UNDERLYING.includes(target) && !ALLOWED.has(r) && bypassImports(clean, path.dirname(f), target)) found[target].push(r)
    }
    if (src.includes(TOAST_CALL + '(') && !ALLOWED.has(r)) found[TOAST_CALL].push(r)
  }
  for (const k of Object.keys(found)) found[k] = [...new Set(found[k])].sort()
  return found
}

const CHAT_DIRS = ['ui/lib/chat/', 'ui/lib/usage/']

function callArgs(src, open) {
  const args = []
  let depth = 0, start = open + 1, quote = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) { args.push(src.slice(start, i)); return args }
    } else if (c === ',' && depth === 1) { args.push(src.slice(start, i)); start = i + 1 }
  }
  return args
}

function keyStrings(expr, src) {
  const keys = []
  for (const m of expr.matchAll(/(^|[(?:]|\?\?|\|\||&&)\s*['"]([^'"]+)['"]/g)) keys.push(m[2])
  for (const m of expr.matchAll(/(^|[(?:]|\?\?|\|\||&&)\s*([A-Za-z_$][\w$]*)\s*(?=\[|\)|$|\?\?|\|\||&&)/g)) {
    const def = new RegExp(`\\bconst\\s+${m[2]}\\s*=\\s*`).exec(src)
    if (!def) continue
    let depth = 0, quote = null, end = src.length
    for (let i = def.index + def[0].length; i < src.length; i++) {
      const c = src[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = null
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      else if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') depth--
      else if ((c === ';' || c === '\n') && depth === 0) { end = i; break }
    }
    for (const s of src.slice(def.index + def[0].length, end).matchAll(/['"]([^'"]+)['"]/g)) keys.push(s[1])
  }
  return keys
}

export function scanNotifyKeys(files, read = f => fs.readFileSync(f, 'utf8')) {
  const used = new Map()
  const add = (k, f) => used.set(k, [...(used.get(k) ?? []), rel(f)])
  for (const f of files) {
    const src = read(f)
    const chat = CHAT_DIRS.some(d => rel(f).startsWith(d))
    const imports = importsOf(src).some(s => /notice\/(?:notify|banner-bind)\.mjs$|^\.\/(?:notify|banner-bind)\.mjs$/.test(s))
    if (!imports && !chat) continue
    const names = chat ? '(?:notify|tell|untell)' : 'notify'
    for (const m of src.matchAll(new RegExp(`\\b${names}\\s*\\(`, 'g'))) {
      const [first] = callArgs(src, m.index + m[0].length - 1)
      if (first !== undefined) for (const k of keyStrings(first, src)) add(k, f)
    }
    for (const m of src.matchAll(/\bbindBanner\s*\(/g)) {
      const [, second] = callArgs(src, m.index + m[0].length - 1)
      if (second !== undefined) for (const k of keyStrings(second, src)) add(k, f)
    }
  }
  return used
}

const golden = p => JSON.parse(fs.readFileSync(p, 'utf8'))
const files = () => walk(UI)

test('#4361 畫提示的底層只准通知函式匯入：現有呼叫點記進基準，只准減、不准加', () => {
  const now = scanBypass(files())
  const base = golden(BYPASS)
  const added = [], stale = []
  for (const k of Object.keys(now)) {
    for (const f of now[k]) if (!(base[k] ?? []).includes(f)) added.push(`${k} ← ${f}`)
    for (const f of base[k] ?? []) if (!now[k].includes(f)) stale.push(`${k} ← ${f}`)
  }
  assert.deepEqual(added, [], '新的檔案直接用了畫提示的底層（底部條、頂端橫幅宿主、右下角小視窗）。要顯示提示請呼叫 notify(鍵)，並在 app/ui/lib/notice/message-table.mjs 加一列（畫面規範 4A-5）')
  assert.deepEqual(stale, [], '這些檔案已經不直接用底層了，請把它們從 app/test/golden/notify-bypass.json 刪掉（基準只准減少）')
})

test('#4361 notify(鍵) 的鍵都要在訊息表裡；沒人用的鍵記進基準，只准減少', () => {
  const used = scanNotifyKeys(files())
  const keys = new Set(MESSAGES.map(r => r.key))
  const unknown = [...used.keys()].filter(k => !keys.has(k))
  assert.deepEqual(unknown, [], '呼叫了訊息表沒有的鍵')
  const unused = MESSAGES.filter(r => !r.remote).map(r => r.key).filter(k => !used.has(k)).sort()
  const base = golden(UNUSED)
  assert.deepEqual(Object.entries(base).filter(([, why]) => typeof why !== 'string' || !why.trim()).map(([k]) => k), [], '每個沒人用的鍵都要寫一句理由（哪一張單搬進來）')
  assert.deepEqual(unused.filter(k => !(k in base)), [], '訊息表新增的鍵要同一張 PR 就有人呼叫；暫時沒人用的記進 app/test/golden/notify-unused.json 要有理由（只准減少）')
  assert.deepEqual(Object.keys(base).filter(k => !unused.includes(k)), [], '這些鍵現在有人用了，請從 app/test/golden/notify-unused.json 刪掉')
})

const SYS_ROWS = new Set(['ui/lib/status/bar-status.mjs', 'ui/lib/chat/chat-note.mjs', 'ui/lib/rooms/room-hub.mjs', 'ui/lib/mobile/mobile-rooms.mjs'])
const ROW_BUILDERS = new Set(['ui/lib/status/bar-status.mjs', 'ui/lib/notice/notify-sinks.mjs'])

export function scanRecordRows(files, read = f => fs.readFileSync(f, 'utf8')) {
  return files.flatMap(f => {
    const r = rel(f)
    const src = read(f).replace(/(^|\s)\/\/.*$/gm, '$1')
    return [
      ...(!SYS_ROWS.has(r) && /\bk:\s*['"]sys['"]/.test(src) ? [`${r} 直接寫系統小字`] : []),
      ...(!ROW_BUILDERS.has(r) && /\bbarRecordEntry\b/.test(src) ? [`${r} 直接組記錄行`] : []),
    ]
  })
}

test('#4365 對話尾端記錄行只准從通知出口寫；後台與群組的系統行照舊', () => {
  assert.deepEqual(scanRecordRows(files()), [], '前端自己要寫的記錄行請呼叫 notify(鍵)，位置填 B（app/ui/lib/notice/message-table.mjs）')
  const caught = scanRecordRows([path.join(UI, 'pages/x/new.mjs')], () => "lg.push({ k: 'sys', text })\nbarRecordEntry({ text })")
  assert.deepEqual(caught, ['ui/pages/x/new.mjs 直接寫系統小字', 'ui/pages/x/new.mjs 直接組記錄行'])
  assert.deepEqual(scanRecordRows([path.join(UI, 'pages/x/new.mjs')], () => "  // k: 'sys' 的說明\nconst a = 'https://x' // barRecordEntry"), [])
})

test('#4361 掃描器本身：抓得到新增的繞過與不在表裡的鍵', () => {
  const out2 = scanBypass([path.join(UI, 'pages/x/new.mjs'), path.join(UI, 'lib/notice/notify-sinks.mjs')], f => (f.endsWith('new.mjs') ? "import { createBarStatus } from '../../lib/status/bar-status.mjs'\nwindowApi.showToast({})" : "import { barRecordEntry } from '../status/bar-status.mjs'"))
  assert.deepEqual(out2['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'])
  assert.deepEqual(out2[TOAST_CALL], ['ui/pages/x/new.mjs'])
  const keys = scanNotifyKeys([path.join(UI, 'pages/x/new.mjs')], () => "import { notify } from '../../lib/notice/notify.mjs'\nnotify('no_such', {})\nnotify('waiting_reply')")
  assert.deepEqual([...keys.keys()].sort(), ['no_such', 'waiting_reply'])
  const none = scanNotifyKeys([path.join(UI, 'pages/x/other.mjs')], () => "notify('waiting_reply')")
  const bound = scanNotifyKeys([path.join(UI, 'pages/x/bind.mjs')], () => "import { bindBanner } from '../../lib/notice/banner-bind.mjs'\nbindBanner(watch, 'waiting_reply', () => ({ on: true }))")
  assert.deepEqual([...bound.keys()], ['waiting_reply'], '用 bindBanner 登記的鍵也算有人呼叫')
  const sibling = scanNotifyKeys([path.join(UI, 'lib/notice/sibling.mjs')], () => "import { bindBanner } from './banner-bind.mjs'\nbindBanner(watch, 'waiting_reply', () => ({ on: true }))")
  assert.deepEqual([...sibling.keys()], ['waiting_reply'], 'lib/notice/ 裡用同層路徑匯入的也算')
  assert.equal(none.size, 0, '沒有從 notify.mjs 匯入的 notify 是別的東西（例如參數），不算')
})

test('#4366 notify-guard 只認呼叫算用：聊天與用量資料夾裡呼叫外的同名字串不算有人用，呼叫裡三元與對照表的鍵照算、寫錯照抓', () => {
  const chatFile = path.join(UI, 'lib/chat/x.mjs')
  const bare = scanNotifyKeys([chatFile], () => "const a = 'waiting_reply'\nif (warn === 'login') {}\nconst b = 'compact' in u")
  assert.deepEqual([...bare.keys()], [], '呼叫外出現與鍵同名的字串（例如 warn === login、compact in u）不算有人用這個鍵')
  const ternary = scanNotifyKeys([chatFile], () => "tell(key === 'save' ? 'save_failed' : 'photo_failed', { text })\ntell(n.phase === 'failed' ? 'op_failed' : n.phase === 'done' ? 'op_done' : 'op_working')")
  assert.deepEqual([...ternary.keys()].sort(), ['op_done', 'op_failed', 'op_working', 'photo_failed', 'save_failed'], '三元分支裡的鍵算有人用，條件裡比對的字串（save、failed、done）不是鍵')
  const typo = scanNotifyKeys([chatFile], () => "tell(ok ? 'op_done' : 'op_failde')\nuntell('remote_inf')")
  assert.deepEqual([...typo.keys()].sort(), ['op_done', 'op_failde', 'remote_inf'], '呼叫裡寫錯的鍵要抓出來跟訊息表對')
  const map = scanNotifyKeys([chatFile], () => "const ROW = Object.freeze({\n  danger: 'remote_danger',\n  ask: 'remote_ask',\n  warn: 'remote_warn',\n})\ntell(ROW[s.level] ?? 'remote_warn', { text })")
  assert.deepEqual([...map.keys()].sort(), ['remote_ask', 'remote_danger', 'remote_warn'], '經對照表間接傳進 tell 的鍵算有人用')
  const mapTypo = scanNotifyKeys([chatFile], () => "const ROW = { ask: 'remote_askk' }\ntell(ROW[s.level])")
  assert.deepEqual([...mapTypo.keys()], ['remote_askk'], '對照表裡寫錯的鍵也要抓出來')
  const usageBare = scanNotifyKeys([path.join(UI, 'lib/usage/x.mjs')], () => "const a = 'waiting_reply'")
  assert.deepEqual([...usageBare.keys()], [], '用量資料夾同樣只認呼叫')
})

test('#4359 只匯入常數不算繞道：partner-ops 只拿 HANDOVER_PATH_MARK 那種匯入不進基準，真的建底部條、橫幅、通知分頁寫入仍算', () => {
  const page = path.join(UI, 'pages/x/new.mjs')
  const constants = scanBypass([page], () => "import { BAR_LONG_CHARS, BAR_PRIORITY } from '../../lib/status/bar-status.mjs'\nimport { BANNER_CLOSE } from '../../lib/notice/banner-host.mjs'\nimport { D_MAX } from '../../lib/notice/notice-d-store.mjs'")
  assert.deepEqual(constants['ui/lib/status/bar-status.mjs'], [], '只匯入底部條的常數不是自己畫底部條')
  assert.deepEqual(constants['ui/lib/notice/banner-host.mjs'], [])
  assert.deepEqual(constants['ui/lib/notice/notice-d-store.mjs'], [])
  const drawing = scanBypass([page], () => "import { BAR_PRIORITY, createBarStatus as mkBar } from '../../lib/status/bar-status.mjs'\nimport { bannerHost } from '../../lib/notice/banner-host.mjs'\nimport { createNoticeDStore } from '../../lib/notice/notice-d-store.mjs'")
  assert.deepEqual(drawing['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '混著常數匯入建底部條的函式（改名也一樣）仍是繞道')
  assert.deepEqual(drawing['ui/lib/notice/banner-host.mjs'], ['ui/pages/x/new.mjs'])
  assert.deepEqual(drawing['ui/lib/notice/notice-d-store.mjs'], ['ui/pages/x/new.mjs'])
  const opaque = scanBypass([page], () => "import * as bar from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(opaque['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '整包匯入分不出拿了什麼，照算繞道')
  const dynamic = scanBypass([page], () => "const bar = await import('../../lib/status/bar-status.mjs')")
  assert.deepEqual(dynamic['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '動態匯入照算繞道')
  const other = scanBypass([page], () => "import { createBarStatus } from '../../lib/chat/chatpane/pane-bar.mjs'\nimport { BAR_PRIORITY } from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(other['ui/lib/status/bar-status.mjs'], [], '同名函式從別的檔匯入不算用到底層')
  const stringName = scanBypass([page], () => `import { "createBarStatus" as mk } from '../../lib/status/bar-status.mjs'`)
  assert.deepEqual(stringName['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '字串名匯入畫底部條的函式仍是繞道')
  const commentInBraces = scanBypass([page], () => "import {/*x*/ createBarStatus} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(commentInBraces['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '大括號裡夾註解匯入畫底部條的函式仍是繞道')
  const reexport = scanBypass([page], () => "export { createBarStatus } from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(reexport['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '轉匯出畫底部條的函式仍是繞道')
  const reexportStringName = scanBypass([page], () => `export { "createBarStatus" as mk } from '../../lib/status/bar-status.mjs'`)
  assert.deepEqual(reexportStringName['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '字串名轉匯出畫底部條的函式仍是繞道')
  const backtickDynamic = scanBypass([page], () => 'const bar = await import(`../../lib/status/bar-status.mjs`)')
  assert.deepEqual(backtickDynamic['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '反引號動態匯入照算繞道')
  const noSpace = scanBypass([page], () => "import{createBarStatus}from'../../lib/status/bar-status.mjs'")
  assert.deepEqual(noSpace['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '無空白的匯入句照算繞道')
  const noSpaceConstant = scanBypass([page], () => "import{BAR_PRIORITY}from'../../lib/status/bar-status.mjs'")
  assert.deepEqual(noSpaceConstant['ui/lib/status/bar-status.mjs'], [], '無空白匯入常數不算繞道')
  const stringConstant = scanBypass([page], () => `import { "BAR_PRIORITY" as p } from '../../lib/status/bar-status.mjs'`)
  assert.deepEqual(stringConstant['ui/lib/status/bar-status.mjs'], [], '字串名匯入常數不算繞道')
  const commentConstant = scanBypass([page], () => "import {/*x*/ BAR_PRIORITY} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(commentConstant['ui/lib/status/bar-status.mjs'], [], '大括號裡夾註解匯入常數不算繞道')
  const commentBeforePath = scanBypass([page], () => "import {createBarStatus} from/*c*/'../../lib/status/bar-status.mjs'")
  assert.deepEqual(commentBeforePath['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'from 與路徑之間夾註解匯入畫底部條的函式仍是繞道')
  const commentDynamic = scanBypass([page], () => "const bar = await import/*c*/('../../lib/status/bar-status.mjs')")
  assert.deepEqual(commentDynamic['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'import 與括號之間夾註解的動態匯入照算繞道')
  const starNoSpace = scanBypass([page], () => "import*as bar from'../../lib/status/bar-status.mjs'")
  assert.deepEqual(starNoSpace['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '星號匯入 as 前後無空白照算繞道')
  const lineCommentFrom = scanBypass([page], () => "import {createBarStatus} from//c\n'../../lib/status/bar-status.mjs'")
  assert.deepEqual(lineCommentFrom['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'from 貼著行註解匯入畫底部條的函式仍是繞道')
  const lineCommentBraces = scanBypass([page], () => "import {createBarStatus//c\n} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(lineCommentBraces['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '大括號裡名字貼著行註解匯入畫底部條的函式仍是繞道')
  const lineCommentDynamic = scanBypass([page], () => "const bar = await import//c\n('../../lib/status/bar-status.mjs')")
  assert.deepEqual(lineCommentDynamic['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'import 貼著行註解的動態匯入照算繞道')
  const httpsString = scanBypass([page], () => "const u = 'https://example.com/a//b'; import {createBarStatus} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(httpsString['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '字串裡的 https:// 不能被當行註解剝掉、連後面的匯入一起吞掉')
  const slashStringConstant = scanBypass([page], () => "const u = 'a//b'; import {BAR_PRIORITY} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(slashStringConstant['ui/lib/status/bar-status.mjs'], [], '字串裡的 // 後面匯入常數仍不算繞道')
  const asGluedLeft = scanBypass([page], () => `import {"createBarStatus"as mk} from '../../lib/status/bar-status.mjs'`)
  assert.deepEqual(asGluedLeft['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '字串名貼著 as 匯入畫底部條的函式仍是繞道')
  const asGluedRight = scanBypass([page], () => `export {createBarStatus as"mk"} from '../../lib/status/bar-status.mjs'`)
  assert.deepEqual(asGluedRight['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'as 貼著字串名轉匯出畫底部條的函式仍是繞道')
  const asSubstring = scanBypass([page], () => `import {"hasHint"as h, wantsRecord as wr} from '../../lib/status/bar-status.mjs'`)
  assert.deepEqual(asSubstring['ui/lib/status/bar-status.mjs'], [], '名字裡含 as 子字串不能被誤切、常數與 helper 匯入不算繞道')
  const throwRegex = scanBypass([page], () => "function f(){ throw /x\\//; } import {createBarStatus} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(throwRegex['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'throw 後面的正規式不能被誤剝、把同行後面的匯入藏掉')
  const unicodeAlias = scanBypass([page], () => "import {createBarStatus as 畫提示} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(unicodeAlias['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], '畫底部條的函式改成 Unicode 名字匯入仍是繞道')
  const unicodeDefault = scanBypass([page], () => "import 畫提示 from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(unicodeDefault['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'Unicode 名字的預設匯入分不出拿了什麼，照算繞道')
  const unicodeStar = scanBypass([page], () => "import * as 畫提示 from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(unicodeStar['ui/lib/status/bar-status.mjs'], ['ui/pages/x/new.mjs'], 'Unicode 名字的星號匯入照算繞道')
  const unicodeConstant = scanBypass([page], () => "import {BAR_PRIORITY as 畫提示} from '../../lib/status/bar-status.mjs'")
  assert.deepEqual(unicodeConstant['ui/lib/status/bar-status.mjs'], [], '常數改成 Unicode 名字匯入不算繞道')
})

test('#4359 底層三檔匯出逐項已分類：新增未分類匯出先紅，登記畫提示或常數/helper 才放行', () => {
  for (const targetPath of UNDERLYING) {
    const src = fs.readFileSync(path.join(APP, targetPath), 'utf8')
    assert.deepEqual(unclassifiedExports(src, targetPath), [], `${targetPath} 有未分類匯出：畫提示的登記進 DRAWING，常數/helper 登記進 PASS_THROUGH，沒登記不准預設放行`)
    const exported = new Set(underlyingExports(src))
    const stale = [...DRAWING[targetPath], ...PASS_THROUGH[targetPath]].filter(n => !exported.has(n))
    assert.deepEqual(stale, [], `${targetPath} 分類清單有已不存在的匯出，請刪掉過期登記`)
    assert.deepEqual([...DRAWING[targetPath]].filter(n => PASS_THROUGH[targetPath].has(n)), [], `${targetPath} 同一匯出不能同時登記畫提示與常數/helper`)
  }
  assert.deepEqual(unclassifiedExports('export function drawNewHint() {}\nexport const NEW_CONST = 1\nexport async function* genHint() {}\nexport { drawNewHint as "renamed" }', 'ui/lib/status/bar-status.mjs'), ['drawNewHint', 'NEW_CONST', 'genHint', 'renamed'], '新增未分類匯出要被抓出來')
  assert.deepEqual(unclassifiedExports('export default function drawNewHint() {}', 'ui/lib/status/bar-status.mjs'), ['default'], '新增 default 匯出未分類要被抓出來')
  assert.deepEqual(unclassifiedExports('export const BAR_PRIORITY = 1, drawNew = 2', 'ui/lib/status/bar-status.mjs'), ['drawNew'], '同一句多宣告的後面幾項未分類要全抓')
  assert.deepEqual(unclassifiedExports('export const BAR_PRIORITY = { a: 1, b: 2 }, drawNew = () => 1, drawMore = 3', 'ui/lib/status/bar-status.mjs'), ['drawNew', 'drawMore'], '初始值裡有逗號時多宣告仍要逐項抓')
  assert.deepEqual(unclassifiedExports('export let BAR_PRIORITY, drawNew', 'ui/lib/status/bar-status.mjs'), ['drawNew'], '沒有初始值的多宣告後面幾項未分類要抓')
  assert.deepEqual(unclassifiedExports('export const { drawNew } = x', 'ui/lib/status/bar-status.mjs'), ['drawNew'], '解構匯出的名字未分類要抓')
  assert.deepEqual(unclassifiedExports('export const { a: drawRenamed, BAR_PRIORITY, ...drawRest } = x', 'ui/lib/status/bar-status.mjs'), ['drawRenamed', 'drawRest'], '解構改名與其餘項未分類要抓、已分類的常數不誤報')
  assert.deepEqual(unclassifiedExports('export const [drawNew] = x', 'ui/lib/status/bar-status.mjs'), ['drawNew'], '陣列解構匯出的名字未分類要抓')
  assert.deepEqual(unclassifiedExports('  export const drawNew = 1\n\texport function drawFn() {}\n  export { drawNamed }', 'ui/lib/status/bar-status.mjs'), ['drawNew', 'drawFn', 'drawNamed'], '行首有空白的匯出未分類要抓')
  assert.deepEqual(unclassifiedExports('  export default drawNew', 'ui/lib/status/bar-status.mjs'), ['default'], '行首有空白的 default 匯出未分類要抓')
  assert.deepEqual(unclassifiedExports('  export * from "./x.mjs"', 'ui/lib/status/bar-status.mjs'), ['*'], '行首有空白的星號轉匯出未分類要抓')
  assert.deepEqual(unclassifiedExports('export { hasHint as"renamed" }', 'ui/lib/status/bar-status.mjs'), ['renamed'], 'as 貼著字串名的匯出名未分類要抓')
  assert.deepEqual(unclassifiedExports('export { "hasHint"as renamed }', 'ui/lib/status/bar-status.mjs'), ['renamed'], '字串名貼著 as 的匯出名未分類要抓、含 as 的原名不誤切')
  assert.deepEqual(unclassifiedExports('export default /x\\//; export const drawNew = 1', 'ui/lib/status/bar-status.mjs'), ['default', 'drawNew'], 'default 後面的正規式不能被誤剝、把同行後面的匯出藏掉')
  assert.deepEqual(unclassifiedExports('export class X extends /x\\//.constructor {} export const drawNew = 1', 'ui/lib/status/bar-status.mjs'), ['X', 'drawNew'], 'extends 後面的正規式不能被誤剝、把同行後面的匯出藏掉')
  assert.deepEqual(unclassifiedExports('export const BAR_PRIORITY = (()=>{ throw /x\\// })(); export const drawNew = 1', 'ui/lib/status/bar-status.mjs'), ['drawNew'], 'throw 後面的正規式不能被誤剝、把同行後面的匯出藏掉')
  assert.deepEqual(unclassifiedExports('export function 畫提示() {}', 'ui/lib/status/bar-status.mjs'), ['畫提示'], 'Unicode 名字的函式匯出未分類要抓')
  assert.deepEqual(unclassifiedExports('export const 畫提示 = 1', 'ui/lib/status/bar-status.mjs'), ['畫提示'], 'Unicode 名字的常數匯出未分類要抓')
  assert.deepEqual(unclassifiedExports('export const BAR_PRIORITY = 1, 畫提示 = 2', 'ui/lib/status/bar-status.mjs'), ['畫提示'], '多宣告第二項是 Unicode 名字未分類要抓')
  assert.deepEqual(unclassifiedExports('export { 畫提示 }', 'ui/lib/status/bar-status.mjs'), ['畫提示'], '大括號匯出 Unicode 名字未分類要抓')
  assert.deepEqual(unclassifiedExports('export { 畫提示 as renamed }', 'ui/lib/status/bar-status.mjs'), ['renamed'], 'Unicode 名字改名匯出的新名未分類要抓')
  assert.deepEqual(unclassifiedExports('export const {1.5: drawNew} = x', 'ui/lib/status/bar-status.mjs'), ['drawNew'], '小數數字 key 的解構匯出不掛死、綁的名字未分類要抓')
  assert.deepEqual(unclassifiedExports('export const {1.5: BAR_PRIORITY} = x', 'ui/lib/status/bar-status.mjs'), [], '小數數字 key 綁到已分類常數不誤報')
  assert.deepEqual(unclassifiedExports('export const {10n: drawNew, 0x10: drawMore} = x', 'ui/lib/status/bar-status.mjs'), ['drawNew', 'drawMore'], '帶字母尾巴的數字 key 整個是 key、不能把尾巴當綁的名字')
  assert.deepEqual(unclassifiedExports('export const {café: drawNew} = x', 'ui/lib/status/bar-status.mjs'), ['drawNew'], 'Unicode key 的解構匯出不掛死、綁的名字未分類要抓')
  assert.deepEqual(unclassifiedExports('export const {café} = x', 'ui/lib/status/bar-status.mjs'), ['café'], 'Unicode 名字簡寫解構匯出不掛死、未分類要抓')
  assert.deepEqual(unclassifiedExports('export const {café: BAR_PRIORITY} = x', 'ui/lib/status/bar-status.mjs'), [], 'Unicode key 綁到已分類常數不誤報')
  assert.deepEqual(unclassifiedExports('export const [drawNew, @] = x', 'ui/lib/status/bar-status.mjs'), ['drawNew'], '解構裡有認不出的字元不能掛死、認得的名字照抓')
})
