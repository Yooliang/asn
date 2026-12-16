import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd, rustShape } from '../helpers/hint-registry-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src-tauri', 'src')

const PATTERNS = [
  { re: /\b(runner|self)\s*\.\s*(spawn|spawn_clean|spawn_detached)\s*\(/g, label: m => `${m[1]}.${m[2]}`, name: m => m[2] },
  { re: /\.\s*(spawn_clean|spawn_detached)\s*\(/g, label: m => m[1], name: m => m[1] },
  { re: /\b(gui_path|spawn_gui|start_in_workspace\w*|spawn_in_workspace_clean)\s*\(/g, label: m => m[1], name: m => m[1] },
  { re: /\.\s*(start)\s*\(\s*[^)\s]/g, label: () => '.start', name: m => m[1] },
  { re: /\.\s*(spawn)\s*\(\s*&/g, label: () => '.spawn', name: m => m[1] },
  { re: /\.\s*(gui)(?![\w(])/g, label: () => 'dir.gui', name: m => m[1] },
]

const GATE_PATTERNS = [
  { re: /\b(service_for|panel_error)\s*\(/g, label: m => m[1], name: m => m[1] },
]

const ALLOWED = [
  { file: 'launch/term/open.rs', fn: 'open_staged', callee: 'spawn_in_workspace_clean', count: 2, reason: 'open_staged 非共用服務分支開夥伴／pi 視窗（含建不起視窗時換顯示方式重試一次）；上層有兩條閘門：夥伴經 win_term::open_window、pi 經 pi_term::open_pi，兩者對 TurnedOff／Unavailable 都不呼叫 host、改原生主控台；Windows 共用服務在用時走 open_mux，Linux 沒用共用服務時靠本人裝的桌面版開窗' },
  { file: 'launch/term/open.rs', fn: 'open_staged', callee: 'start_in_workspace', count: 1, reason: 'open_staged 無 env 分支開 agy／grok 面板；面板入口 start 開頭先過 panel_error 閘門，Windows 共用服務沒在用就擋下，Linux 靠本人裝的桌面版開窗' },
  { file: 'launch/wezterm/startup.rs', fn: 'start_in_workspace_clean', callee: 'spawn_in_workspace_clean', count: 1, reason: '死入口 start_in_workspace_clean 的轉呼叫本體，正式碼無呼叫端（見死入口登記）；乾淨環境開夥伴視窗的共用路徑，經 gui_path 取路徑，沒有桌面版就擋下' },
  { file: 'launch/wezterm/startup.rs', fn: 'start', callee: 'spawn_gui', count: 1, reason: '死入口 WezTerm::start 的本體，正式碼無呼叫端（見死入口登記）；經 gui_path 取路徑，沒有桌面版就擋下' },
  { file: 'launch/wezterm/startup.rs', fn: 'start_in_workspace', callee: 'spawn_gui', count: 1, reason: '面板路徑 start_in_workspace 的啟動路徑，經 gui_path 取路徑，沒有桌面版就擋下；上層面板入口先過 panel_error 閘門' },
  { file: 'launch/wezterm/startup.rs', fn: 'spawn_in_workspace_clean', callee: 'gui_path', count: 1, reason: 'spawn_in_workspace_clean 取桌面版路徑處；沒有桌面版（Windows 安裝檔已不附視窗程式）回 NO_GUI 擋下，Linux 用本人裝的桌面版。gui 欄位是 pub、型別上不是唯一出口，直取另行登記在 finder 那一列' },
  { file: 'launch/wezterm/startup.rs', fn: 'spawn_gui', callee: 'gui_path', count: 1, reason: 'spawn_gui 取桌面版路徑處；沒有桌面版回 NO_GUI 擋下，Linux 用本人裝的桌面版。gui 欄位是 pub、型別上不是唯一出口，直取另行登記在 finder 那一列' },
  { file: 'launch/wezterm/startup.rs', fn: 'spawn_in_workspace_clean', callee: 'runner.spawn_clean', count: 1, reason: '真正啟動 GUI 程序處，程式路徑是 gui_path()? 的結果，沒有桌面版先擋下；乾淨環境只帶給的 env' },
  { file: 'launch/wezterm/startup.rs', fn: 'spawn_gui', callee: 'runner.spawn', count: 1, reason: '真正啟動 GUI 程序處，程式路徑是 gui_path()? 的結果，沒有桌面版先擋下' },
  { file: 'launch/wezterm/finder.rs', fn: 'gui_path', callee: 'dir.gui', count: 1, reason: '全正式碼唯一一處直取 gui 欄位，就在 gui_path 本體裡做沒有桌面版回 NO_GUI 的檢查；欄位是 pub，別處直取就能繞過檢查，所以直取一律登記，新增直取紅燈' },
  { file: 'launch/wezterm/traits.rs', fn: 'spawn_clean', callee: 'self.spawn', count: 1, reason: 'Runner trait 預設實作轉呼叫，啟動哪個程式由呼叫端決定（GUI 路徑走 gui_path、mux 走 server 路徑），本身不是開窗入口' },
  { file: 'launch/wezterm/traits.rs', fn: 'spawn_detached', callee: 'self.spawn_clean', count: 1, reason: 'Runner trait 預設實作轉呼叫，啟動哪個程式由呼叫端決定，本身不是開窗入口' },
  { file: 'launch/mux.rs', fn: 'ensure', callee: 'runner.spawn_detached', count: 1, reason: '起共用終端服務 mux-server，程式路徑是 self.server，不是 GUI 視窗程式' },
  { file: 'launch/term/facade.rs', fn: 'start_remote', callee: '.start', count: 1, reason: '遠端開 agy／grok 面板入口 terms.start，進 TermService::start 後先過 panel_error 閘門，不是 WezTerm::start' },
  { file: 'bridge/launcher.rs', fn: 'start_fresh', callee: '.start', count: 1, reason: 'LaunchEnv trait 預設實作退回自己的 start，開窗路徑在實作端經 win_term／pi_term 閘門，不是 WezTerm::start' },
  { file: 'bridge/launcher.rs', fn: 'begin', callee: '.start', count: 1, reason: '遠端開新夥伴經 LaunchEnv::start，開窗路徑在實作端經 win_term／pi_term 閘門，不是 WezTerm::start' },
  { file: 'agent_setup/login.rs', fn: 'one_round', callee: '.spawn', count: 1, reason: '登入程序 Spawner::spawn 起登入用程式，不是 WezTerm::spawn 開窗格' },
  { file: 'agent_setup/device_login.rs', fn: 'run_device_login_with', callee: '.spawn', count: 1, reason: '登入程序 Spawner::spawn 起登入用程式，不是 WezTerm::spawn 開窗格' },
]

const DEAD = [
  { file: 'launch/wezterm/startup.rs', def: /pub fn start\s*\(/g, entry: 'WezTerm::start', reason: '死入口：正式碼無呼叫端，只有測試呼叫；留著是公開的 GUI 開窗入口，新增帶參數的 .start( 呼叫會被掃描擋下要登記理由' },
  { file: 'launch/wezterm/cli_ops.rs', def: /pub fn spawn\s*\(/g, entry: 'WezTerm::spawn', reason: '死入口：正式碼無呼叫端，只有測試呼叫；mux 開窗格走 open_mux 的 runner.run_clean 下 cli spawn --new-window，不走這支；新增 .spawn(& 呼叫會被掃描擋下要登記理由' },
  { file: 'launch/wezterm/startup.rs', def: /pub fn start_in_workspace_clean\s*\(/g, entry: 'WezTerm::start_in_workspace_clean', reason: '死入口：正式碼無呼叫端，正式路徑直接呼叫 spawn_in_workspace_clean 再 wait_sock_classified 分段判斷失敗；新增呼叫會被掃描擋下要登記理由' },
  { file: 'launch/wezterm/finder.rs', def: /pub gui\s*:/g, entry: 'WezTermDir.gui 欄位', reason: 'gui 欄位是 pub，直取可繞過 gui_path 的 NO_GUI 檢查，所以 gui_path 不是型別上的唯一出口；目前直取只有 gui_path 本體一處已登記，欄位改 private 或新增直取都要重新登記' },
]

const GATE_ALLOWED = [
  { file: 'launch/term/facade.rs', fn: 'service', callee: 'service_for', count: 1, reason: 'WinTermHost::service 與 PiTermHost 共用的服務狀態來源，第三參數是 MUX_OFF_REASON 有沒有記下開不成原因' },
  { file: 'launch/term/watch.rs', fn: 'live_with', callee: 'service_for', count: 1, reason: '啟動時算面板服務狀態，只在 background 時寫入，第三參數是 blocked || locked' },
  { file: 'launch/term/open.rs', fn: 'start', callee: 'panel_error', count: 1, reason: '面板入口 start 開頭擋下服務沒在用，解析指令與開窗之前' },
]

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

function fnRanges(shape) {
  const ranges = []
  for (const m of shape.matchAll(/\bfn\s+([A-Za-z_]\w*)/g)) {
    const paren = shape.indexOf('(', m.index + m[0].length)
    if (paren < 0) continue
    let depth = 0
    let close = paren
    for (; close < shape.length; close++) {
      if (shape[close] === '(') depth++
      else if (shape[close] === ')' && --depth === 0) break
    }
    let open = -1
    for (let i = close + 1; i < shape.length; i++) {
      if (shape[i] === '{') { open = i; break }
      if (shape[i] === ';') break
    }
    if (open >= 0) ranges.push({ name: m[1], from: open, to: matchBrace(shape, open) })
  }
  return ranges
}

function scanWith(file, text, patterns) {
  const shape = rustShape(rustProd(text.replace(/\r\n/g, '\n')))
  const ranges = fnRanges(shape)
  const seen = new Set()
  const found = []
  for (const p of patterns) {
    for (const m of shape.matchAll(p.re)) {
      const name = p.name(m)
      const at = m.index + m[0].lastIndexOf(name)
      if (seen.has(at)) continue
      seen.add(at)
      if (/\bfn\s+$/.test(shape.slice(0, at))) continue
      const owner = ranges.filter(r => at > r.from && at < r.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]
      found.push({ file, fn: owner?.name ?? '<module>', callee: p.label(m), line: shape.slice(0, at).split('\n').length, at })
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ at, ...rest }) => rest)
}

const scanText = (file, text) => scanWith(file, text, PATTERNS)

function callSites(patterns = PATTERNS) {
  return productFiles().flatMap(f => scanWith(path.relative(SRC, f).replaceAll('\\', '/'), fs.readFileSync(f, 'utf8'), patterns))
}

function tally(sites) {
  const rows = new Map()
  for (const s of sites) {
    const key = `${s.file} ${s.fn} ${s.callee}`
    rows.set(key, { file: s.file, fn: s.fn, callee: s.callee, count: (rows.get(key)?.count ?? 0) + 1 })
  }
  return [...rows.values()].sort((a, b) => `${a.file} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.fn} ${b.callee}`))
}

const read = rel => rustProd(fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n'))
const norm = s => s.replace(/\s+/g, ' ').trim()

function fnText(rel, marker) {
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

function assertArms(body, offGuard, unavailableGuard, hostCall, afterHost) {
  const b = norm(body)
  assert.ok(!b.includes('&& false'), '守衛不能加 && false 把分流關掉')
  const iOff = b.indexOf(`${offGuard} => {`)
  const iUnavailable = b.indexOf(`${unavailableGuard} => {`)
  const iHost = b.indexOf(hostCall)
  assert.ok(iOff >= 0, `找不到完整守衛 ${offGuard}`)
  assert.ok(iUnavailable > iOff && iHost > iUnavailable, 'TurnedOff、Unavailable 兩臂要在 host 開窗之前先分流')
  const offArm = b.slice(iOff, iUnavailable)
  assert.ok(offArm.includes('return fallback()'), 'TurnedOff 直接走退路')
  assert.ok(!offArm.includes(hostCall.split('(')[0] + '('), 'TurnedOff 不呼叫 host')
  const unavailableArm = b.slice(iUnavailable, iHost)
  assert.ok(!unavailableArm.includes(hostCall.split('(')[0] + '('), 'Unavailable 不呼叫 host')
  assert.ok(b.indexOf(afterHost) > iHost, 'Unavailable 分流後落到退路')
}

test('#3110 GUI 入口呼叫點逐項登記：正式 Rust 碼的 gui_path／spawn_gui／start_in_workspace*／spawn_in_workspace_clean／.start(帶參數／.spawn(&／runner.spawn*／dir.gui 直取與放行清單逐項（檔案、所在函式、被呼叫名、次數）相同，新增未登記入口紅燈', () => {
  const sites = callSites()
  const want = ALLOWED.map(({ file, fn, callee, count }) => ({ file, fn, callee, count }))
    .sort((a, b) => `${a.file} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.fn} ${b.callee}`))
  assert.deepEqual(tally(sites), want, `呼叫點明細：${sites.map(s => `${s.file}:${s.line} ${s.fn} ${s.callee}`).join('、')}`)
  for (const row of ALLOWED) assert.ok(row.reason.length > 0, `${row.file} ${row.fn} ${row.callee} 要寫放行理由`)
})

test('#3110 死入口與 pub gui 欄位登記：WezTerm::start／WezTerm::spawn／start_in_workspace_clean 定義各恰好一處、正式碼無呼叫端，gui 欄位仍是 pub 且理由寫明', () => {
  for (const row of DEAD) {
    const shape = rustShape(read(row.file))
    assert.equal([...shape.matchAll(row.def)].length, 1, `${row.entry} 定義要在 ${row.file} 恰好一處`)
    assert.ok(row.reason.length > 0, `${row.entry} 要寫死入口理由`)
  }
  const sites = callSites()
  assert.ok(!sites.some(s => s.callee === 'start_in_workspace_clean'), 'start_in_workspace_clean 正式碼無呼叫端')
  assert.ok(!sites.some(s => s.callee === '.spawn' && s.file.startsWith('launch/')), 'WezTerm::spawn 正式碼無呼叫端')
  assert.ok(!sites.some(s => s.callee === '.start' && s.file.startsWith('launch/wezterm/')), 'WezTerm::start 正式碼無呼叫端')
})

test('#3110 掃描器認得出假入口：跨行呼叫、新檔 w.start／w.spawn／dir.gui／runner.spawn 都算，定義只排除該次命中不跳整行，字串與測試模組裡的不算，換所在函式計數鍵不同', () => {
  const fake = [
    'pub fn sneak(w: &WezTerm) { w.start(cwd, cmd); }',
    'pub fn sneak2(w: &WezTerm) { w.spawn(&sock, cwd, cmd); let g = dir.gui.clone(); self.runner.spawn(g, args, env); }',
    'pub fn cross(w: &WezTerm) { w.start_in_workspace',
    '    (cwd, ws, cmd); }',
    'pub fn spawn_gui(&self) { self.spawn_gui(args); }',
    'pub fn strings() { let s = "w.start(cwd, cmd)"; }',
    '#[cfg(test)]',
    'mod tests { fn t(w: &WezTerm) { w.spawn_gui(args); } }',
    '',
  ].join('\n')
  assert.deepEqual(scanText('launch/sneak.rs', fake).map(({ file, fn, callee }) => ({ file, fn, callee })), [
    { file: 'launch/sneak.rs', fn: 'sneak', callee: '.start' },
    { file: 'launch/sneak.rs', fn: 'sneak2', callee: '.spawn' },
    { file: 'launch/sneak.rs', fn: 'sneak2', callee: 'dir.gui' },
    { file: 'launch/sneak.rs', fn: 'sneak2', callee: 'runner.spawn' },
    { file: 'launch/sneak.rs', fn: 'cross', callee: 'start_in_workspace' },
    { file: 'launch/sneak.rs', fn: 'spawn_gui', callee: 'spawn_gui' },
  ])
  const moved = 'pub fn a(w: &WezTerm) { w.spawn_gui(args); }\npub fn b(w: &WezTerm) { w.spawn_gui(args); }\n'
  assert.deepEqual(tally(scanText('launch/sneak.rs', moved)), [
    { file: 'launch/sneak.rs', fn: 'a', callee: 'spawn_gui', count: 1 },
    { file: 'launch/sneak.rs', fn: 'b', callee: 'spawn_gui', count: 1 },
  ])
})

test('#3110 第一道閘門 service_for：本體逐字照現行形狀（Windows 沒用共用服務才分 TurnedOff／Unavailable，非 Windows 一律 On），facade 第三參數與 watch 的 if background 寫死，service_for／panel_error 呼叫點總數對照清單', () => {
  assert.equal(norm(fnText('launch/win_term.rs', 'fn service_for(')),
    'fn service_for(windows: bool, use_mux: bool, blocked: bool) -> Service { match (windows && !use_mux, blocked) { (false, _) => Service::On, (true, false) => Service::TurnedOff, (true, true) => Service::Unavailable, } }')
  assert.ok(norm(read('launch/term/facade.rs')).includes('super::win_term::service_for(cfg!(windows), self.use_mux, MUX_OFF_REASON.get().is_some())'), 'facade 第三參數要照現行形狀')
  assert.ok(norm(read('launch/term/watch.rs')).includes('if background { svc.set_panel_service(super::win_term::service_for(cfg!(windows), mux, blocked || locked)); }'), 'watch 只在 background 寫面板服務狀態，第三參數 blocked || locked')
  const sites = callSites(GATE_PATTERNS)
  const want = GATE_ALLOWED.map(({ file, fn, callee, count }) => ({ file, fn, callee, count }))
    .sort((a, b) => `${a.file} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.fn} ${b.callee}`))
  assert.deepEqual(tally(sites), want, `閘門呼叫點明細：${sites.map(s => `${s.file}:${s.line} ${s.fn} ${s.callee}`).join('、')}`)
  for (const row of GATE_ALLOWED) assert.ok(row.reason.length > 0, `${row.file} ${row.callee} 要寫理由`)
})

test('#3110 第二道閘門 panel_error：本體逐字照現行形狀（On 放行、TurnedOff／Unavailable 擋下），面板入口 start 用完整 if let Some(e) 形在解析指令與開窗之前先擋', () => {
  assert.equal(norm(fnText('launch/win_term.rs', 'fn panel_error(')),
    'fn panel_error(service: Service) -> Option<&\'static str> { match service { Service::On => None, Service::TurnedOff => Some("終端服務沒有在使用，agy／grok 終端面板開不了。請在設定打開終端服務，重新啟動 ASN 後再試"), Service::Unavailable => Some("終端服務這次沒有在使用，agy／grok 終端面板開不了。請照設定頁的說明處理後，重新啟動 ASN 再試"), } }')
  const start = norm(fnText('launch/term/open.rs', 'pub fn start(&self, profile: &str'))
  const gate = 'if let Some(e) = super::win_term::panel_error(self.panel_service) { return Err(e.into()); }'
  const iGate = start.indexOf(gate)
  assert.ok(iGate >= 0, '面板入口要用完整形擋下，不能 let _= 丟掉')
  assert.ok(iGate < start.indexOf('resolve_command('), '擋在解析指令之前')
  assert.ok(iGate < start.indexOf('self.open('), '擋在開窗之前')
})

test('#3110 第三道閘門 win_term::open_window：TurnedOff／Unavailable 兩臂守衛照完整形、不呼叫 host 開窗，改走原生主控台退路', () => {
  assertArms(fnText('launch/win_term.rs', 'pub(crate) fn open_window(host:'),
    'Some(h) if h.service() == Service::TurnedOff',
    'Some(h) if h.service() == Service::Unavailable',
    'h.open_window(cwd, spec)',
    'let pid = fallback()?;')
})

test('#3110 pi 閘門 pi_term::open_pi：TurnedOff／Unavailable 兩臂守衛照完整形、不呼叫 host 開 pi，改走原生主控台退路', () => {
  assertArms(fnText('launch/pi_term.rs', 'pub(crate) fn open_pi('),
    'Some(h) if h.service() == super::win_term::Service::TurnedOff',
    'Some(h) if h.service() == super::win_term::Service::Unavailable',
    'h.start_pi(cwd, &argv, &pi_term_env(base_env, env), hidden)',
    'fallback().map(|pid| PiOpened { pid, note: Some(note) })')
})

test('#3110 無視窗版閘門 open_window_only＋headless blocked()：blocked 有原因先回錯不開窗、服務沒啟動回 HEADLESS_NOT_READY、沒有退路，blocked() 照環境變數關掉／服務可用／缺程式三分支，start_window_headless 把 blocked() 結果當第一參數', () => {
  const only = norm(fnText('launch/win_term.rs', 'pub(crate) fn open_window_only('))
  const iBlocked = only.indexOf('if let Some(why) = blocked { log(&why); return Err(why); }')
  assert.ok(iBlocked >= 0, 'open_window_only 要先擋 blocked')
  assert.ok(iBlocked < only.indexOf('host.open_window(cwd, spec)'), '擋在 host 開窗之前')
  assert.ok(only.includes('let Some(host) = host else { log("內建終端服務還沒啟動"); return Err(HEADLESS_NOT_READY.into()); };'), '服務沒啟動回 HEADLESS_NOT_READY')
  assert.ok(!only.includes('fallback'), '無視窗版沒有退路')
  const blocked = norm(fnText('launch/local/headless_open.rs', 'fn blocked(host:'))
  assert.ok(blocked.includes('if let Some(name) = env_off { return Some(format!("內建終端被環境變數 {name}=0 關掉了，這次沒有開窗。請拿掉它再重新啟動 asn-bridge run")); }'), '環境變數關掉先擋')
  assert.ok(blocked.includes('if host?.available() { return None; }'), '服務可用放行')
  assert.ok(blocked.includes('Some(missing_text(state).into())'), '缺程式照下載狀態講原因')
  const headless = norm(read('launch/local/headless_open.rs'))
  assert.ok(headless.includes('win_term::open_window_only(blocked(host.as_deref(), env_off()), host.as_deref(), cwd, &spec)'), 'start_window_headless 把 blocked() 結果當第一參數')
  const blockedCalls = scanWith('launch/local/headless_open.rs', fs.readFileSync(path.join(SRC, 'launch/local/headless_open.rs'), 'utf8'),
    [{ re: /\b(blocked)\s*\(/g, label: m => m[1], name: m => m[1] }])
  assert.deepEqual(tally(blockedCalls), [
    { file: 'launch/local/headless_open.rs', fn: 'no_console', callee: 'blocked', count: 1 },
    { file: 'launch/local/headless_open.rs', fn: 'preflight', callee: 'blocked', count: 1 },
    { file: 'launch/local/headless_open.rs', fn: 'start_window_headless', callee: 'blocked', count: 1 },
  ])
})
