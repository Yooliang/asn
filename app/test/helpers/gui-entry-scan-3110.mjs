import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd, rustShape } from './rust-source-scan.mjs'

export const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src-tauri', 'src')

const ENTRY_METHODS = 'start_in_workspace\\w*|spawn_in_workspace_clean|spawn_gui|gui_path|spawn_clean|spawn_detached|start|spawn'

const PATTERNS = [
  { re: /\b(WezTerm|WezTermDir|Runner)\s*::\s*(?:r#)?(start_in_workspace\w*|spawn_in_workspace_clean|spawn_gui|gui_path|spawn_clean|spawn_detached|start|spawn)(?![\w])/g, label: m => `${m[1]}::${m[2]}`, name: m => m[2] },
  { find: aliasHits },
  { re: />\s*::\s*(?:r#)?(start_in_workspace\w*|spawn_in_workspace_clean|spawn_gui|gui_path|spawn_clean|spawn_detached|start|spawn)(?![\w])/g, label: m => `>::${m[1]}`, name: m => m[1] },
  { re: /\b(runner|self)\s*\.\s*(?:r#)?(spawn|spawn_clean|spawn_detached)\s*\(/g, label: m => `${m[1]}.${m[2]}`, name: m => m[2] },
  { re: /\.\s*(?:r#)?(spawn_clean|spawn_detached)\s*\(/g, label: m => m[1], name: m => m[1] },
  { re: /\b(?:r#)?(gui_path|spawn_gui|start_in_workspace\w*|spawn_in_workspace_clean)\s*\(/g, label: m => m[1], name: m => m[1] },
  { re: /\.\s*(?:r#)?(start)\s*\(\s*[^)\s]/g, label: () => '.start', name: m => m[1] },
  { re: /\.\s*(?:r#)?(spawn)\s*\(\s*&/g, label: () => '.spawn', name: m => m[1] },
  { find: spawnHits },
  { re: /\.\s*(?:r#)?(gui)(?![\w(])/g, label: () => 'dir.gui', name: m => m[1] },
  { find: destrHits },
]

export const GATE_PATTERNS = [
  { re: /\b(?:r#)?(service_for|panel_error|set_panel_service)\s*\(/g, label: m => m[1], name: m => m[1] },
]

export const ALLOWED = [
  { file: 'launch/term/open.rs', impl: 'impl<R: Runner, F: Fs> TermService<R, F>', fn: 'open_staged', callee: 'spawn_in_workspace_clean', count: 2, reason: 'open_staged 非共用服務分支開夥伴／pi 視窗（含建不起視窗時換顯示方式重試一次）；上層有兩條閘門：夥伴經 win_term::open_window、pi 經 pi_term::open_pi，兩者對 TurnedOff／Unavailable 都不呼叫 host、改原生主控台；Windows 共用服務在用時走 open_mux，Linux 沒用共用服務時靠本人裝的桌面版開窗' },
  { file: 'launch/term/open.rs', impl: 'impl<R: Runner, F: Fs> TermService<R, F>', fn: 'open_staged', callee: 'start_in_workspace', count: 1, reason: 'open_staged 無 env 分支開 agy／grok 面板；面板入口 start 開頭先過 panel_error 閘門，Windows 共用服務沒在用就擋下，Linux 靠本人裝的桌面版開窗' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'start_in_workspace_clean', callee: 'spawn_in_workspace_clean', count: 1, reason: '死入口 start_in_workspace_clean 的轉呼叫本體，正式碼無呼叫端（見死入口登記）；乾淨環境開夥伴視窗的共用路徑，經 gui_path 取路徑，沒有桌面版就擋下' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'start', callee: 'spawn_gui', count: 1, reason: '死入口 WezTerm::start 的本體，正式碼無呼叫端（見死入口登記）；經 gui_path 取路徑，沒有桌面版就擋下' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'start_in_workspace', callee: 'spawn_gui', count: 1, reason: '面板路徑 start_in_workspace 的啟動路徑，經 gui_path 取路徑，沒有桌面版就擋下；上層面板入口先過 panel_error 閘門' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'spawn_in_workspace_clean', callee: 'gui_path', count: 1, reason: 'spawn_in_workspace_clean 取桌面版路徑處；沒有桌面版（Windows 安裝檔已不附視窗程式）回 NO_GUI 擋下，Linux 用本人裝的桌面版。gui 欄位是 pub、型別上不是唯一出口，直取另行登記在 finder 那一列' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'spawn_gui', callee: 'gui_path', count: 1, reason: 'spawn_gui 取桌面版路徑處；沒有桌面版回 NO_GUI 擋下，Linux 用本人裝的桌面版。gui 欄位是 pub、型別上不是唯一出口，直取另行登記在 finder 那一列' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'spawn_in_workspace_clean', callee: 'runner.spawn_clean', count: 1, reason: '真正啟動 GUI 程序處，程式路徑是 gui_path()? 的結果，沒有桌面版先擋下；乾淨環境只帶給的 env' },
  { file: 'launch/wezterm/startup.rs', impl: 'impl<\'a> WezTerm<\'a>', fn: 'spawn_gui', callee: 'runner.spawn', count: 1, reason: '真正啟動 GUI 程序處，程式路徑是 gui_path()? 的結果，沒有桌面版先擋下' },
  { file: 'launch/wezterm/finder.rs', impl: 'impl WezTermDir', fn: 'gui_path', callee: 'dir.gui', count: 1, reason: '全正式碼唯一一處直取 gui 欄位，就在 gui_path 本體裡做沒有桌面版回 NO_GUI 的檢查；欄位是 pub，別處直取就能繞過檢查，所以直取一律登記，新增直取紅燈' },
  { file: 'launch/wezterm/traits.rs', impl: 'trait Runner', fn: 'spawn_clean', callee: 'self.spawn', count: 1, reason: 'Runner trait 預設實作轉呼叫，啟動哪個程式由呼叫端決定（GUI 路徑走 gui_path、mux 走 server 路徑），本身不是開窗入口' },
  { file: 'launch/wezterm/traits.rs', impl: 'trait Runner', fn: 'spawn_detached', callee: 'self.spawn_clean', count: 1, reason: 'Runner trait 預設實作轉呼叫，啟動哪個程式由呼叫端決定，本身不是開窗入口' },
  { file: 'launch/mux.rs', impl: 'impl Mux<\'_>', fn: 'ensure', callee: 'runner.spawn_detached', count: 1, reason: '起共用終端服務 mux-server，程式路徑是 self.server，不是 GUI 視窗程式' },
  { file: 'launch/term/facade.rs', impl: '', fn: 'start_remote', callee: '.start', count: 1, reason: '遠端開 agy／grok 面板入口 terms.start，進 TermService::start 後先過 panel_error 閘門，不是 WezTerm::start' },
  { file: 'bridge/launcher.rs', impl: 'trait LaunchEnv: Send + Sync', fn: 'start_fresh', callee: '.start', count: 1, reason: 'LaunchEnv trait 預設實作退回自己的 start，開窗路徑在實作端經 win_term／pi_term 閘門，不是 WezTerm::start' },
  { file: 'bridge/launcher.rs', impl: 'impl Launcher', fn: 'begin', callee: '.start', count: 1, reason: '遠端開新夥伴經 LaunchEnv::start，開窗路徑在實作端經 win_term／pi_term 閘門，不是 WezTerm::start' },
  { file: 'agent_setup/login.rs', impl: '', fn: 'one_round', callee: '.spawn', count: 1, reason: '登入程序 Spawner::spawn 起登入用程式，不是 WezTerm::spawn 開窗格' },
  { file: 'agent_setup/device_login.rs', impl: '', fn: 'run_device_login_with', callee: '.spawn', count: 1, reason: '登入程序 Spawner::spawn 起登入用程式，不是 WezTerm::spawn 開窗格' },
]

export const DEAD = [
  { file: 'launch/wezterm/startup.rs', def: /pub fn (?:r#)?start\s*\(/g, entry: 'WezTerm::start', reason: '死入口：正式碼無呼叫端，只有測試呼叫；留著是公開的 GUI 開窗入口，新增帶參數的 .start(／WezTerm::start／別名 W::start 呼叫或取函式指標會被掃描擋下要登記理由' },
  { file: 'launch/wezterm/cli_ops.rs', def: /pub fn (?:r#)?spawn\s*\(/g, entry: 'WezTerm::spawn', reason: '死入口：正式碼無呼叫端，只有測試呼叫；mux 開窗格走 open_mux 的 runner.run_clean 下 cli spawn --new-window，不走這支；新增 .spawn(&／三參數 .spawn(（首參巢狀呼叫／區塊也算）／WezTerm::spawn／別名 W::spawn／R::spawn 呼叫或取函式指標會被掃描擋下要登記理由' },
  { file: 'launch/wezterm/startup.rs', def: /pub fn (?:r#)?start_in_workspace_clean\s*\(/g, entry: 'WezTerm::start_in_workspace_clean', reason: '死入口：正式碼無呼叫端，正式路徑直接呼叫 spawn_in_workspace_clean 再 wait_sock_classified 分段判斷失敗；新增呼叫會被掃描擋下要登記理由' },
  { file: 'launch/wezterm/finder.rs', def: /pub (?:r#)?gui\s*:/g, entry: 'WezTermDir.gui 欄位', reason: 'gui 欄位是 pub，直取可繞過 gui_path 的 NO_GUI 檢查，所以 gui_path 不是型別上的唯一出口；目前直取只有 gui_path 本體一處已登記，巢狀／閉包／let-else 解構取 gui 也會被掃描擋下，欄位改 private 或新增直取／解構都要重新登記' },
]

export const GATE_ALLOWED = [
  { file: 'launch/term/facade.rs', impl: 'impl super::win_term::WinTermHost for LiveTerms', fn: 'service', callee: 'service_for', count: 1, reason: 'WinTermHost::service 覆寫的服務狀態來源，第三參數是 MUX_OFF_REASON 有沒有記下開不成原因；PiTermHost::service 覆寫轉呼叫這支，兩支覆寫本體另逐字斷言，刪掉 Pi 覆寫退回 trait 預設 On 會紅' },
  { file: 'launch/term/watch.rs', impl: '', fn: 'live_with', callee: 'service_for', count: 1, reason: '啟動時算面板服務狀態，只在 background 時寫入，第三參數是 blocked || locked' },
  { file: 'launch/term/watch.rs', impl: '', fn: 'live_with', callee: 'set_panel_service', count: 1, reason: '全正式碼唯一一處寫面板服務狀態，就在 watch 的 if background 裡寫 service_for 的結果；別處再寫（例如寫死 On）會被登記擋下' },
  { file: 'vendors/grok/grok_resume.rs', impl: 'impl<R: Runner, F: Fs> TermService<R, F>', fn: 'grok_ready', callee: 'panel_error', count: 1, reason: '接手 Grok 開終端之前先擋服務沒在用（#6519）；resume_grok 開窗前先呼叫 grok_ready' },
  { file: 'launch/term/open.rs', impl: 'impl<R: Runner, F: Fs> TermService<R, F>', fn: 'start', callee: 'panel_error', count: 1, reason: '面板入口 start 開頭擋下服務沒在用，解析指令與開窗之前' },
]

function skipWs(shape, i) {
  while (i < shape.length && /\s/.test(shape[i])) i++
  return i
}

function matchPair(shape, open) {
  const pairs = { '(': ')', '[': ']', '{': '}' }
  const close = pairs[shape[open]]
  let depth = 0
  for (let i = open; i < shape.length; i++) {
    if (shape[i] === shape[open]) depth++
    else if (shape[i] === close && --depth === 0) return i
  }
  return shape.length - 1
}

function skipAngle(shape, open) {
  let depth = 0
  for (let i = open; i < shape.length; i++) {
    if (shape.startsWith('->', i)) { i++; continue }
    if (shape[i] === '<') depth++
    else if (shape[i] === '>' && --depth === 0) return i + 1
  }
  return shape.length
}

function splitTop(shape, from, to) {
  const parts = []
  let start = from
  let paren = 0
  let bracket = 0
  let brace = 0
  for (let i = from; i < to; i++) {
    const c = shape[i]
    if (c === ':' && shape[i + 1] === ':' && shape[i + 2] === '<') { i = skipAngle(shape, i + 2) - 1; continue }
    if (c === '<' && paren === 0 && bracket === 0 && brace === 0) {
      const end = skipAngle(shape, i)
      if (/^\s*::/.test(shape.slice(end, to))) { i = end - 1; continue }
    }
    if (c === '(') paren++
    else if (c === ')') paren--
    else if (c === '[') bracket++
    else if (c === ']') bracket--
    else if (c === '{') brace++
    else if (c === '}') brace--
    else if (c === ',' && paren === 0 && bracket === 0 && brace === 0) { parts.push([start, i]); start = i + 1 }
  }
  parts.push([start, to])
  return parts
}

function topArrow(shape, from, to) {
  let paren = 0
  let bracket = 0
  let brace = 0
  for (let i = from; i < to; i++) {
    const c = shape[i]
    if (c === '(') paren++
    else if (c === ')') paren--
    else if (c === '[') bracket++
    else if (c === ']') bracket--
    else if (c === '{') brace++
    else if (c === '}') brace--
    else if (c === '=' && shape[i + 1] === '>' && paren === 0 && bracket === 0 && brace === 0) return i
  }
  return -1
}

function useAliases(shape) {
  const aliases = new Map()
  for (const m of shape.matchAll(/\buse\s+([^;]+);/g)) {
    for (const a of m[1].matchAll(/\b(WezTermDir|WezTerm|Runner)\s+as\s+(?:r#)?([A-Za-z_]\w*)/g)) {
      if (a[2] !== '_') aliases.set(a[2], a[1])
    }
    for (const a of m[1].matchAll(/\b(WezTermDir|WezTerm|Runner)\s*::\s*\{\s*self\s+as\s+(?:r#)?([A-Za-z_]\w*)/g)) {
      if (a[2] !== '_') aliases.set(a[2], a[1])
    }
  }
  return aliases
}

function aliasHits(shape) {
  const hits = []
  for (const [alias, canonical] of useAliases(shape)) {
    if (alias === canonical) continue
    const re = new RegExp(`\\b(?:r#)?${alias}\\s*::\\s*(?:r#)?(${ENTRY_METHODS})(?![\\w])`, 'g')
    for (const m of shape.matchAll(re)) {
      hits.push({ at: m.index + m[0].lastIndexOf(m[1]), name: m[1], label: `${canonical}::${m[1]}` })
    }
  }
  return hits.sort((a, b) => a.at - b.at)
}

function spawnHits(shape) {
  const hits = []
  for (const m of shape.matchAll(/\.\s*(?:r#)?spawn(?![\w])/g)) {
    let i = skipWs(shape, m.index + m[0].length)
    if (shape.startsWith('::<', i)) i = skipWs(shape, skipAngle(shape, i + 2))
    if (shape[i] !== '(') continue
    const close = matchPair(shape, i)
    const inner = shape.slice(i + 1, close)
    if (/^\s*(?:async\s+(?:move\s+)?(?:\{|\|)|(?:move\s+)?\|)/.test(inner)) continue
    const args = splitTop(shape, i + 1, close).filter(([a, b]) => shape.slice(a, b).trim().length > 0)
    if (args.length >= 3) hits.push({ at: m.index + m[0].lastIndexOf('spawn'), name: 'spawn', label: '.spawn' })
  }
  return hits
}

function fnSignature(shape, from) {
  let angle = 0
  let brace = 0
  let params = null
  for (let i = from; i < shape.length; i++) {
    const c = shape[i]
    if (shape.startsWith('->', i)) { i++; continue }
    if (c === '{') {
      if (params && angle === 0 && brace === 0) return { params, body: i }
      brace++
    } else if (c === '}') {
      if (brace === 0) break
      brace--
    } else if (brace === 0 && c === '<') angle++
    else if (brace === 0 && c === '>' && angle > 0) angle--
    else if (brace === 0 && angle === 0 && c === ';') break
    else if (brace === 0 && angle === 0 && c === '(' && !params) {
      const close = matchPair(shape, i)
      const after = shape.slice(skipWs(shape, close + 1))
      if (/^(?:\{|;|->|where(?![\w]))/.test(after)) params = [i, close]
      i = close
    }
  }
  return { params, body: -1 }
}

function patternRanges(shape) {
  const ranges = []
  for (const m of shape.matchAll(/\b(let|for)\b/g)) {
    const start = m.index + m[0].length
    if (m[1] === 'for') {
      const before = shape.slice(Math.max(0, m.index - 40), m.index).replace(/\s+$/, '')
      if (/[\w>\]]$/.test(before) && !/\b(?:else|return|move)$/.test(before)) continue
      if (shape[skipWs(shape, start)] === '<') continue
    }
    let paren = 0
    let bracket = 0
    let brace = 0
    for (let i = start; i < shape.length; i++) {
      const c = shape[i]
      if (paren === 0 && bracket === 0 && brace === 0) {
        if (c === ';') { ranges.push([start, i]); break }
        if (m[1] === 'let' && c === '=' && shape[i + 1] !== '=' && shape[i + 1] !== '>' && !'<>!+-*/%&|^.'.includes(shape[i - 1] ?? '')) { ranges.push([start, i]); break }
        if (m[1] === 'for' && shape.startsWith('in', i) && !/[\w]/.test(shape[i - 1] ?? '') && !/[\w]/.test(shape[i + 2] ?? '')) { ranges.push([start, i]); break }
      }
      if (c === '(') paren++
      else if (c === ')') paren--
      else if (c === '[') bracket++
      else if (c === ']') bracket--
      else if (c === '{') brace++
      else if (c === '}') brace--
      if (paren < 0 || bracket < 0 || brace < 0) break
    }
  }
  for (const m of shape.matchAll(/\bfn\s+(?:r#)?[A-Za-z_]\w*/g)) {
    const sig = fnSignature(shape, m.index + m[0].length)
    if (sig.params) ranges.push(sig.params)
  }
  for (const m of shape.matchAll(/\|/g)) {
    if (shape[m.index + 1] === '|' || shape[m.index - 1] === '|') continue
    const before = shape.slice(Math.max(0, m.index - 40), m.index).replace(/\s+$/, '')
    if (!/(?:^|[=(:,;{[]|=>|&|\bmove|\breturn)$/.test(before)) continue
    let paren = 0
    let bracket = 0
    let brace = 0
    let angle = 0
    let valid = true
    for (let i = m.index + 1; i < shape.length; i++) {
      const c = shape[i]
      if (c === '(') paren++
      else if (c === ')') paren--
      else if (c === '[') bracket++
      else if (c === ']') bracket--
      else if (c === '{') brace++
      else if (c === '}') brace--
      else if (c === '<') angle++
      else if (c === '>' && angle > 0) angle--
      if (paren < 0 || bracket < 0 || brace < 0) { valid = false; break }
      if (paren === 0 && bracket === 0 && brace === 0) {
        if (c === '|' && shape[i + 1] !== '|' && shape[i - 1] !== '|') { if (valid) ranges.push([m.index, i]); break }
        if (c === ';' || (c === '=' && angle === 0)) break
      }
    }
  }
  for (const m of shape.matchAll(/\bmatch\b/g)) {
    let paren = 0
    let bracket = 0
    for (let i = m.index + m[0].length; i < shape.length; i++) {
      const c = shape[i]
      if (c === '(') paren++
      else if (c === ')') paren--
      else if (c === '[') bracket++
      else if (c === ']') bracket--
      else if (paren === 0 && bracket === 0 && c === ';') break
      else if (paren === 0 && bracket === 0 && c === '{') {
        const close = matchPair(shape, i)
        if (topArrow(shape, i + 1, close) < 0) { i = close; continue }
        for (const [a, b] of splitTop(shape, i + 1, close)) {
          const arrow = topArrow(shape, a, b)
          if (arrow >= 0) ranges.push([a, arrow])
        }
        break
      }
      if (paren < 0 || bracket < 0) break
    }
  }
  for (const m of shape.matchAll(/\b(?:assert_matches|debug_assert_matches|matches)!\s*\(/g)) {
    const open = m.index + m[0].length - 1
    const close = matchPair(shape, open)
    for (const part of splitTop(shape, open + 1, close).slice(1)) ranges.push(part)
  }
  return ranges
}

function destrHits(shape) {
  const ranges = patternRanges(shape)
  const names = new Set(['WezTermDir'])
  for (const [alias, canonical] of useAliases(shape)) if (canonical === 'WezTermDir') names.add(alias)
  const hits = []
  for (const name of names) {
    const re = new RegExp(`\\b(?:r#)?${name}\\s*\\{`, 'g')
    for (const m of shape.matchAll(re)) {
      if (!ranges.some(([a, b]) => m.index >= a && m.index < b)) continue
      const open = m.index + m[0].length - 1
      const close = matchPair(shape, open)
      for (const [a, b] of splitTop(shape, open + 1, close)) {
        const field = shape.slice(a, b).match(/^(\s*(?:ref\s+)?(?:mut\s+)?(?:r#)?)(gui)(?![\w])\s*(?::|@|$)/)
        if (field) hits.push({ at: a + field[1].length, name: 'gui', label: 'WezTermDir{gui}' })
      }
    }
  }
  return hits.sort((x, y) => x.at - y.at)
}

function productFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'tests' ? [] : productFiles(full)
    return e.name.endsWith('.rs') && !isRustTestFile(e.name) ? [full] : []
  })
}

function matchBrace(shape, open) {
  let depth = 0
  for (let i = open; i < shape.length; i++) {
    if (shape[i] === '{') depth++
    else if (shape[i] === '}' && --depth === 0) return i
  }
  return shape.length - 1
}

function contextRanges(shape) {
  const ranges = []
  for (const m of shape.matchAll(/(?:^|\n)[ \t]*(?:pub(?:\([^)]*\))?\s+)?(impl|trait)\b([^{;]*)\{/g)) {
    const open = m.index + m[0].length - 1
    ranges.push({ impl: `${m[1]}${m[2]}`.replace(/\s+/g, ' ').trim(), from: open, to: matchBrace(shape, open) })
  }
  return ranges
}

function fnRanges(shape) {
  const ranges = []
  for (const m of shape.matchAll(/\bfn\s+(?:r#)?([A-Za-z_]\w*)/g)) {
    const sig = fnSignature(shape, m.index + m[0].length)
    if (sig.body >= 0) ranges.push({ name: m[1], from: m.index, to: matchBrace(shape, sig.body) })
    else if (sig.params) ranges.push({ name: m[1], from: m.index, to: sig.params[1] })
  }
  return ranges
}

export function scanWith(file, text, patterns) {
  const shape = rustShape(rustProd(text.replace(/\r\n/g, '\n')))
  const ranges = fnRanges(shape)
  const contexts = contextRanges(shape)
  const seen = new Set()
  const found = []
  for (const p of patterns) {
    const hits = p.find ? p.find(shape) : [...shape.matchAll(p.re)].map(m => ({ at: m.index + m[0].lastIndexOf(p.name(m)), label: p.label(m) }))
    for (const hit of hits) {
      const at = hit.at
      if (seen.has(at)) continue
      seen.add(at)
      if (/\bfn\s+(?:r#)?$/.test(shape.slice(0, at))) continue
      const owner = ranges.filter(r => at > r.from && at < r.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]
      const impl = owner ? (contexts.filter(r => owner.from > r.from && owner.from < r.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]?.impl ?? '') : ''
      found.push({ file, impl, fn: owner?.name ?? '<module>', callee: hit.label, line: shape.slice(0, at).split('\n').length, at })
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ at, ...rest }) => rest)
}

export const scanText = (file, text) => scanWith(file, text, PATTERNS)

export function callSites(patterns = PATTERNS) {
  return productFiles().flatMap(f => scanWith(path.relative(SRC, f).replaceAll('\\', '/'), fs.readFileSync(f, 'utf8'), patterns))
}

export function tally(sites) {
  const rows = new Map()
  for (const s of sites) {
    const key = `${s.file} ${s.impl} ${s.fn} ${s.callee}`
    rows.set(key, { file: s.file, impl: s.impl, fn: s.fn, callee: s.callee, count: (rows.get(key)?.count ?? 0) + 1 })
  }
  return [...rows.values()].sort((a, b) => `${a.file} ${a.impl} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.impl} ${b.fn} ${b.callee}`))
}

export const read = rel => rustProd(fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n'))
export const norm = s => s.replace(/\s+/g, ' ').trim()

export const countOf = (text, needle) => text.split(needle).length - 1

function blockText(rel, marker) {
  const text = read(rel)
  const shape = rustShape(text)
  const hits = [...shape.matchAll(new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))]
  assert.equal(hits.length, 1, `${rel} 找 ${marker} 要恰好一處，實際 ${hits.length} 處`)
  const at = hits[0].index
  const paren = shape.indexOf('(', at)
  let depth = 0
  let close = paren
  for (; close < shape.length; close++) {
    if (shape[close] === '(') depth++
    else if (shape[close] === ')' && --depth === 0) break
  }
  const open = shape.indexOf('{', close)
  assert.ok(open > close, `${rel} ${marker} 找不到本體`)
  return text.slice(at, matchBrace(shape, open) + 1)
}

export const fnText = blockText

export function implFnText(rel, implMarker, marker) {
  const text = read(rel)
  const textShape = rustShape(text)
  const implHits = [...textShape.matchAll(new RegExp(implMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))]
  assert.equal(implHits.length, 1, `${rel} 找 ${implMarker} 要恰好一處，實際 ${implHits.length} 處`)
  const implAt = implHits[0].index
  const implOpen = textShape.indexOf('{', implAt)
  const impl = text.slice(implAt, matchBrace(textShape, implOpen) + 1)
  const shape = rustShape(impl)
  const hits = [...shape.matchAll(new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))]
  assert.equal(hits.length, 1, `${rel} ${implMarker} 裡找 ${marker} 要恰好一處，實際 ${hits.length} 處`)
  const at = hits[0].index
  const open = shape.indexOf('{', shape.indexOf(')', at))
  assert.ok(open > at, `${rel} ${implMarker} ${marker} 找不到本體`)
  return impl.slice(at, matchBrace(shape, open) + 1)
}

export function assertArms(body, offGuard, unavailableGuard, hostCall, afterHost) {
  const b = norm(body)
  assert.ok(!b.includes('&& false'), '守衛不能加 && false 把分流關掉')
  const callee = hostCall.match(/\.(\w+)\(/)[1]
  assert.equal(countOf(b, `.${callee}(`), 1, `host 呼叫 .${callee}( 要恰好一處`)
  assert.equal(countOf(b, hostCall), 1, `host 呼叫 ${hostCall} 要恰好一處`)
  const iOff = b.indexOf(`${offGuard} => {`)
  const iUnavailable = b.indexOf(`${unavailableGuard} => {`)
  const iHost = b.indexOf(hostCall)
  assert.ok(iOff >= 0, `找不到完整守衛 ${offGuard}`)
  assert.ok(iUnavailable > iOff, 'TurnedOff 臂要在 Unavailable 臂之前')
  const offEnd = matchBrace(b, iOff + offGuard.length + 4)
  const unavailableEnd = matchBrace(b, iUnavailable + unavailableGuard.length + 4)
  assert.ok(iHost > unavailableEnd, 'host 開窗要在 TurnedOff、Unavailable 兩臂之後')
  const offArm = b.slice(iOff, offEnd + 1)
  assert.ok(offArm.includes('return fallback()'), 'TurnedOff 直接走退路')
  assert.ok(!offArm.includes(`.${callee}(`), 'TurnedOff 不呼叫 host')
  const unavailableArm = b.slice(iUnavailable, unavailableEnd + 1)
  assert.ok(!unavailableArm.includes(`.${callee}(`), 'Unavailable 不呼叫 host')
  assert.ok(b.indexOf(afterHost) > iHost, 'Unavailable 分流後落到退路')
}
