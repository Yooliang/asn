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

const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|\s)\/\/.*$/gm, '$1')

export function underlyingExports(src) {
  const clean = stripComments(src)
  const names = []
  for (const m of clean.matchAll(/^export\s+(?:async\s+)?(?:(?:const|let|var|class)\s+|function\*?\s*)([\w$]+)/gm)) names.push(m[1])
  for (const m of clean.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const seg = part.trim().split(/\s+as\s+/)
      const exported = (seg[1] ?? seg[0]).trim().replace(/^['"`]|['"`]$/g, '')
      if (exported) names.push(exported)
    }
  }
  if (/^export\s+default\b/m.test(clean)) names.push('default')
  if (/^export\s*\*/m.test(clean)) names.push('*')
  return names
}

export function unclassifiedExports(src, targetPath) {
  return underlyingExports(src).filter(n => !DRAWING[targetPath].has(n) && !PASS_THROUGH[targetPath].has(n))
}

export function bypassImports(src, fromDir, targetPath) {
  const drawing = DRAWING[targetPath]
  if (!drawing) return false
  const hits = spec => spec.startsWith('.') && rel(path.resolve(fromDir, spec)) === targetPath
  const clean = stripComments(src)
  for (const m of clean.matchAll(/\b(?:import|export)\s*(\{[^}]*\}|\*(?:\s*as\s*[\w$]+)?|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s*[\w$]+))?)\s*from\s*['"`]([^'"`]+)['"`]/g)) {
    if (!hits(m[2])) continue
    const named = /^\{([\s\S]*)\}$/.exec(m[1].trim())
    if (!named) return true
    const names = named[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0].trim().replace(/^['"`]|['"`]$/g, '')).filter(Boolean)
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
})
