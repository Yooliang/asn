import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd } from '../helpers/hint-registry-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src-tauri', 'src')
const CALL = /\b(gui_path|spawn_gui|start_in_workspace\w*|spawn_in_workspace_clean)\s*\(/g

const ALLOWED = [
  { file: 'launch/term/open.rs', callee: 'spawn_in_workspace_clean', count: 2, reason: 'open_staged 非共用服務分支開夥伴／pi 視窗（含建不起視窗時換顯示方式重試一次）；Windows 共用服務在用時走 open_mux，沒在用時上層 win_term 閘門不呼叫 host、改原生主控台，Linux 沒用共用服務時靠本人裝的桌面版開窗' },
  { file: 'launch/term/open.rs', callee: 'start_in_workspace', count: 1, reason: 'open_staged 無 env 分支開 agy／grok 面板；面板入口 start 開頭先過 panel_error 閘門，Windows 共用服務沒在用就擋下，Linux 靠本人裝的桌面版開窗' },
  { file: 'launch/wezterm/startup.rs', callee: 'gui_path', count: 2, reason: 'spawn_in_workspace_clean 與 spawn_gui 取桌面版路徑的唯一出口；沒有桌面版（Windows 安裝檔已不附視窗程式）回 NO_GUI 擋下，Linux 用本人裝的桌面版' },
  { file: 'launch/wezterm/startup.rs', callee: 'spawn_gui', count: 2, reason: 'start 與 start_in_workspace 共用的啟動路徑，兩者都經 gui_path 取路徑，沒有桌面版就擋下' },
  { file: 'launch/wezterm/startup.rs', callee: 'spawn_in_workspace_clean', count: 1, reason: 'start_in_workspace_clean 轉呼叫，乾淨環境開夥伴視窗的共用路徑，經 gui_path 取路徑，沒有桌面版就擋下' },
]

function productFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'tests' ? [] : productFiles(full)
    return e.name.endsWith('.rs') && !isRustTestFile(e.name) ? [full] : []
  })
}

function scanText(file, text) {
  const found = []
  rustProd(text.replace(/\r\n/g, '\n')).split('\n').forEach((line, i) => {
    for (const m of line.matchAll(CALL)) {
      if (new RegExp(`fn\\s+${m[1]}\\s*\\(`).test(line)) continue
      found.push({ file, callee: m[1], line: i + 1 })
    }
  })
  return found
}

function callSites() {
  return productFiles().flatMap(f => scanText(path.relative(SRC, f).replaceAll('\\', '/'), fs.readFileSync(f, 'utf8')))
}

function tally(sites) {
  const rows = new Map()
  for (const s of sites) {
    const key = `${s.file} ${s.callee}`
    rows.set(key, { file: s.file, callee: s.callee, count: (rows.get(key)?.count ?? 0) + 1 })
  }
  return [...rows.values()].sort((a, b) => `${a.file} ${a.callee}`.localeCompare(`${b.file} ${b.callee}`))
}

const read = rel => rustProd(fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n'))

function bodyOf(text, start, end) {
  const i = text.indexOf(start)
  assert.ok(i >= 0, `找不到 ${start}`)
  const j = end ? text.indexOf(end, i + start.length) : text.length
  assert.ok(j > i, `找不到 ${end}`)
  return text.slice(i, j)
}

test('#3110 GUI 入口呼叫點逐項登記：正式 Rust 碼的 gui_path／spawn_gui／start_in_workspace*／spawn_in_workspace_clean 呼叫與放行清單逐項相同，新增未登記入口紅燈', () => {
  const sites = callSites()
  const want = ALLOWED.map(({ file, callee, count }) => ({ file, callee, count }))
    .sort((a, b) => `${a.file} ${a.callee}`.localeCompare(`${b.file} ${b.callee}`))
  assert.deepEqual(tally(sites), want, `呼叫點明細：${sites.map(s => `${s.file}:${s.line} ${s.callee}`).join('、')}`)
  for (const row of ALLOWED) assert.ok(row.reason.length > 0, `${row.file} ${row.callee} 要寫放行理由`)
})

test('#3110 掃描器認得出假入口：新檔呼叫算一處，函式定義與測試模組裡的呼叫不算', () => {
  const fake = 'pub fn sneak(w: &WezTerm) { w.start_in_workspace_clean(cwd, ws, cmd, env); }\n#[cfg(test)]\nmod tests { fn t(w: &WezTerm) { w.spawn_gui(args); } }\n'
  assert.deepEqual(scanText('launch/sneak.rs', fake), [{ file: 'launch/sneak.rs', callee: 'start_in_workspace_clean', line: 1 }])
  assert.deepEqual(scanText('launch/wezterm/startup.rs', 'pub fn spawn_gui(&self, args: Vec<String>) {}\n'), [])
})

test('#3110 第一道閘門 service_for：Windows 沒用共用服務才分 TurnedOff／Unavailable，非 Windows 一律 On，兩個呼叫端都傳 cfg!(windows)', () => {
  const body = bodyOf(read('launch/win_term.rs'), 'fn service_for(', 'fn panel_error(')
  assert.match(body, /match \(windows && !use_mux, blocked\)/)
  assert.match(body, /\(false, _\) => Service::On/)
  assert.match(body, /\(true, false\) => Service::TurnedOff/)
  assert.match(body, /\(true, true\) => Service::Unavailable/)
  assert.match(read('launch/term/facade.rs'), /service_for\(cfg!\(windows\), self\.use_mux,/)
  assert.match(read('launch/term/watch.rs'), /service_for\(cfg!\(windows\), mux, blocked \|\| locked\)/)
})

test('#3110 第二道閘門 panel_error：On 放行、TurnedOff／Unavailable 擋下，面板入口 start 在解析指令與開窗之前先擋', () => {
  const gate = bodyOf(read('launch/win_term.rs'), 'fn panel_error(', 'trait WinTermHost')
  assert.match(gate, /Service::On => None/)
  assert.match(gate, /Service::TurnedOff => Some\(/)
  assert.match(gate, /Service::Unavailable => Some\(/)
  const start = bodyOf(read('launch/term/open.rs'), 'pub fn start(&self, profile: &str', 'pub fn set_agy_args')
  const iGate = start.indexOf('panel_error(self.panel_service)')
  assert.ok(iGate >= 0, '面板入口要先擋服務沒在用')
  assert.ok(iGate < start.indexOf('resolve_command('), '擋在解析指令之前')
  assert.ok(iGate < start.indexOf('self.open('), '擋在開窗之前')
})

test('#3110 第三道閘門 win_term::open_window：TurnedOff／Unavailable 不呼叫 host 開窗，改走原生主控台退路', () => {
  const body = bodyOf(read('launch/win_term.rs'), 'pub(crate) fn open_window(host:', 'pub(crate) fn open_window_only(')
  const iOff = body.indexOf('h.service() == Service::TurnedOff')
  const iUnavailable = body.indexOf('h.service() == Service::Unavailable')
  const iHost = body.indexOf('h.open_window(cwd, spec)')
  assert.ok(iOff >= 0 && iUnavailable > iOff && iHost > iUnavailable, 'TurnedOff、Unavailable 兩臂要在 host 開窗之前先分流')
  const offArm = body.slice(iOff, iUnavailable)
  assert.ok(offArm.includes('return fallback()'), 'TurnedOff 直接走退路')
  assert.ok(!offArm.includes('open_window(cwd'), 'TurnedOff 不呼叫 host')
  const unavailableArm = body.slice(iUnavailable, iHost)
  assert.ok(!unavailableArm.includes('open_window(cwd'), 'Unavailable 不呼叫 host')
  assert.ok(body.indexOf('let pid = fallback()?;') > iHost, 'Unavailable 分流後落到退路')
})
