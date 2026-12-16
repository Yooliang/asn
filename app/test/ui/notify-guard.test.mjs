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
  return [...src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map(m => m[1])
}

export function scanBypass(files, read = f => fs.readFileSync(f, 'utf8')) {
  const found = Object.fromEntries([...UNDERLYING, TOAST_CALL].map(k => [k, []]))
  for (const f of files) {
    const r = rel(f)
    const src = read(f)
    for (const spec of importsOf(src)) {
      if (!spec.startsWith('.')) continue
      const target = rel(path.resolve(path.dirname(f), spec))
      if (UNDERLYING.includes(target) && !ALLOWED.has(r)) found[target].push(r)
    }
    if (src.includes(TOAST_CALL + '(') && !ALLOWED.has(r)) found[TOAST_CALL].push(r)
  }
  for (const k of Object.keys(found)) found[k] = [...new Set(found[k])].sort()
  return found
}

const CHAT_DIRS = ['ui/lib/chat/', 'ui/lib/usage/']

export function scanNotifyKeys(files, read = f => fs.readFileSync(f, 'utf8'), known = new Set(MESSAGES.map(r => r.key))) {
  const used = new Map()
  const add = (k, f) => used.set(k, [...(used.get(k) ?? []), rel(f)])
  for (const f of files) {
    const src = read(f)
    const chat = CHAT_DIRS.some(d => rel(f).startsWith(d))
    const imports = importsOf(src).some(s => /notice\/(?:notify|banner-bind)\.mjs$|^\.\/(?:notify|banner-bind)\.mjs$/.test(s))
    if (!imports && !chat) continue
    for (const m of src.matchAll(chat ? /\b(?:notify|tell|untell)\(\s*['"]([^'"]+)['"]/g : /\bnotify\(\s*['"]([^'"]+)['"]/g)) add(m[1], f)
    for (const m of src.matchAll(/\bbindBanner\(\s*\w+\s*,\s*['"]([^'"]+)['"]/g)) add(m[1], f)
    if (chat) for (const m of src.matchAll(/['"]([a-z][a-z0-9_]*)['"]/g)) if (known.has(m[1]) && !(used.get(m[1]) ?? []).includes(rel(f))) add(m[1], f)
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
  const unknown = [...scanNotifyKeys(files(), undefined, new Set()).keys()].filter(k => !keys.has(k))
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
