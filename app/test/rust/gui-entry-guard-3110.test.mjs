import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { rustShape } from '../helpers/rust-source-scan.mjs'
import { ALLOWED, DEAD, GATE_ALLOWED, GATE_PATTERNS, SRC, assertArms, callSites, countOf, fnText, implFnText, norm, read, scanText, scanWith, tally } from '../helpers/gui-entry-scan-3110.mjs'

test('#3110 GUI 入口呼叫點逐項登記：正式 Rust 碼的 gui_path／spawn_gui／start_in_workspace*／spawn_in_workspace_clean／.start(帶參數／.spawn(&與三參數／runner.spawn*／dir.gui 直取與巢狀／閉包解構／UFCS 與 use as 別名 UFCS 與函式指標／r# 前綴與放行清單逐項（檔案、impl、所在函式、被呼叫名、次數）相同，新增未登記入口紅燈', () => {
  const sites = callSites()
  const want = ALLOWED.map(({ file, impl, fn, callee, count }) => ({ file, impl, fn, callee, count }))
    .sort((a, b) => `${a.file} ${a.impl} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.impl} ${b.fn} ${b.callee}`))
  assert.deepEqual(tally(sites), want, `呼叫點明細：${sites.map(s => `${s.file}:${s.line} ${s.impl} ${s.fn} ${s.callee}`).join('、')}`)
  for (const row of ALLOWED) assert.ok(row.reason.length > 0, `${row.file} ${row.fn} ${row.callee} 要寫放行理由`)
})

test('#3110 死入口與 pub gui 欄位登記：WezTerm::start／WezTerm::spawn／start_in_workspace_clean 定義各恰好一處、正式碼無呼叫端，gui 欄位仍是 pub 且理由寫明', () => {
  for (const row of DEAD) {
    const shape = rustShape(read(row.file))
    assert.equal([...shape.matchAll(row.def)].length, 1, `${row.entry} 定義要在 ${row.file} 恰好一處`)
    assert.ok(row.reason.length > 0, `${row.entry} 要寫死入口理由`)
  }
  const sites = callSites()
  assert.ok(!sites.some(s => s.callee.includes('start_in_workspace_clean')), 'start_in_workspace_clean 正式碼無呼叫端')
  assert.ok(!sites.some(s => /^(WezTerm|WezTermDir|Runner)::/.test(s.callee) || s.callee.startsWith('>::')), 'UFCS／函式指標取 WezTerm／Runner 入口正式碼無呼叫端')
  assert.ok(!sites.some(s => s.callee === 'WezTermDir{gui}'), '解構取 gui 正式碼無呼叫端')
  assert.ok(!sites.some(s => s.callee === '.spawn' && s.file.startsWith('launch/')), 'WezTerm::spawn 正式碼無呼叫端')
  assert.ok(!sites.some(s => s.callee === '.start' && s.file.startsWith('launch/wezterm/')), 'WezTerm::start 正式碼無呼叫端')
})

test('#3110 掃描器認得出假入口：跨行呼叫、新檔 w.start／w.spawn／dir.gui／runner.spawn／UFCS／函式指標／r# 前綴／巢狀／閉包／let-else 解構 gui（建構 WezTermDir{gui,cli} 不算）／spawn(sock) 無 & 與首參巢狀呼叫／區塊的三參數 spawn／改名 runner／use as 別名 UFCS 都算，定義只排除該次命中不跳整行，字串與測試模組裡的不算，執行緒與 Command 的 spawn 不算，換所在函式或 impl 計數鍵不同', () => {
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
    { file: 'launch/sneak.rs', impl: '', fn: 'a', callee: 'spawn_gui', count: 1 },
    { file: 'launch/sneak.rs', impl: '', fn: 'b', callee: 'spawn_gui', count: 1 },
  ])
  const ufcs = 'pub fn ufcs(w: &WezTerm) { WezTerm::start(w, cwd, cmd); let f = WezTerm::spawn; Runner::spawn(r, prog, args, env); <WezTerm>::start(w, cwd, cmd); let g = WezTermDir::gui_path; }\n'
  assert.deepEqual(scanText('launch/sneak.rs', ufcs).map(s => s.callee), ['WezTerm::start', 'WezTerm::spawn', 'Runner::spawn', '>::start', 'WezTermDir::gui_path'])
  const raw = 'pub fn raw(w: &WezTerm) { w.r#start(cwd, cmd); let g = dir.r#gui.clone(); w.r#spawn_gui(args); w.r#spawn(sock, cwd, cmd); }\n'
  assert.deepEqual(scanText('launch/sneak.rs', raw).map(s => s.callee), ['.start', 'dir.gui', 'spawn_gui', '.spawn'])
  const destr = [
    'pub fn destr(dir: WezTermDir) { let WezTermDir { gui, .. } = dir; }',
    'pub fn destr2(dir: WezTermDir) { match dir { WezTermDir { gui: g, .. } => g, _ => None }; }',
    'pub fn make(gui: Option<PathBuf>) -> WezTermDir { WezTermDir { gui, cli } }',
    '',
  ].join('\n')
  assert.deepEqual(scanText('launch/sneak.rs', destr).map(({ fn, callee }) => ({ fn, callee })), [
    { fn: 'destr', callee: 'WezTermDir{gui}' },
    { fn: 'destr2', callee: 'WezTermDir{gui}' },
  ])
  const nestedDestr = [
    'pub fn iflet(opt: Option<WezTermDir>) { if let Some(WezTermDir { gui, .. }) = opt { let _ = gui; } }',
    'pub fn tuple(pair: (WezTermDir, u8)) { let (WezTermDir { gui, .. }, n) = pair; }',
    'pub fn tuple2(pair: (u8, WezTermDir)) { let (n, WezTermDir { cli, gui }) = pair; }',
    'pub fn matchtuple(pair: (WezTermDir, u8)) { match pair { (WezTermDir { gui, .. }, _) => gui, _ => None }; }',
    'pub fn matchsome(opt: Option<WezTermDir>) { match opt { Some(WezTermDir { gui: g, .. }) => g, _ => None }; }',
    'pub fn closure() { let f = |WezTermDir { gui, .. }: WezTermDir| gui; let g = move |(WezTermDir { gui, .. }, n): (WezTermDir, u8)| gui; }',
    'pub fn letelse(opt: Option<WezTermDir>) { let Some(WezTermDir { gui, .. }) = opt else { return }; }',
    'pub fn letelse2(pair: (WezTermDir, u8)) { let (WezTermDir { gui, .. }, _) = pair else { return }; }',
    'pub fn whilelet(mut it: It) { while let Some(WezTermDir { gui, .. }) = it.next() { let _ = gui; } }',
    'pub fn forloop(dirs: Vec<WezTermDir>) { for WezTermDir { gui, .. } in dirs { let _ = gui; } }',
    'pub fn param(WezTermDir { gui, .. }: WezTermDir) { let _ = gui; }',
    'pub fn paramtuple((WezTermDir { gui, .. }, n): (WezTermDir, u8)) { let _ = gui; }',
    'pub fn outer(o: Outer) { let Outer { dir: WezTermDir { gui, .. } } = o; }',
    'pub fn matches(dir: WezTermDir) -> bool { matches!(dir, WezTermDir { gui: Some(_), .. }) }',
    '',
  ].join('\n')
  assert.deepEqual(scanText('launch/sneak.rs', nestedDestr).map(({ fn, callee }) => ({ fn, callee })), [
    { fn: 'iflet', callee: 'WezTermDir{gui}' },
    { fn: 'tuple', callee: 'WezTermDir{gui}' },
    { fn: 'tuple2', callee: 'WezTermDir{gui}' },
    { fn: 'matchtuple', callee: 'WezTermDir{gui}' },
    { fn: 'matchsome', callee: 'WezTermDir{gui}' },
    { fn: 'closure', callee: 'WezTermDir{gui}' },
    { fn: 'closure', callee: 'WezTermDir{gui}' },
    { fn: 'letelse', callee: 'WezTermDir{gui}' },
    { fn: 'letelse2', callee: 'WezTermDir{gui}' },
    { fn: 'whilelet', callee: 'WezTermDir{gui}' },
    { fn: 'forloop', callee: 'WezTermDir{gui}' },
    { fn: 'param', callee: 'WezTermDir{gui}' },
    { fn: 'paramtuple', callee: 'WezTermDir{gui}' },
    { fn: 'outer', callee: 'WezTermDir{gui}' },
    { fn: 'matches', callee: 'WezTermDir{gui}' },
  ])
  const builds = [
    'pub fn make(gui: Option<PathBuf>, cli: PathBuf) -> WezTermDir { WezTermDir { gui, cli } }',
    'pub fn make2(gui: Option<PathBuf>, cli: PathBuf) { let dir = WezTermDir { gui, cli }; let pair = (WezTermDir { gui: None, cli: c2 }, 1); let opt = Some(WezTermDir { gui: None, cli: c3 }); }',
    'pub fn make3(x: u8) { match x { _ => WezTermDir { gui: None, cli: c }, }; match WezTermDir { gui: None, cli: c2 } { _ => 1 }; }',
    'pub fn make4() { let f = || WezTermDir { gui: None, cli: c }; let g = |n: u8| WezTermDir { gui: None, cli: c2 }; }',
    'pub fn make5() { if let Some(x) = Some(WezTermDir { gui: None, cli: c }) { let _ = x; } let Some(y) = Some(WezTermDir { gui: None, cli: c2 }) else { return }; }',
    'pub struct WezTermDir { pub gui: Option<PathBuf>, pub cli: PathBuf }',
    '',
  ].join('\n')
  assert.deepEqual(scanText('launch/sneak.rs', builds), [])
  const bareSpawn = 'pub fn sp(w: &WezTerm, r: &dyn Runner) { w.spawn(sock, cwd, cmd); r.spawn(prog, args, env); r.spawn_clean(prog, args, env); }\n'
  assert.deepEqual(scanText('launch/sneak.rs', bareSpawn).map(s => s.callee), ['.spawn', '.spawn', 'spawn_clean'])
  const threads = 'pub fn th() { std::thread::spawn(move || work(a, b)); s.spawn(move || row(a, b, c)); cmd.spawn(); handle.spawn(task); }\n'
  assert.deepEqual(scanText('launch/sneak.rs', threads), [])
  const nestedSpawn = [
    'pub fn sp1(w: &WezTerm) { w.spawn(sock.clone().as_path(), cwd, cmd); }',
    'pub fn sp2(w: &WezTerm) { w.spawn(make_sock(a, b), cwd, cmd); }',
    'pub fn sp3(w: &WezTerm) { w.spawn({ let s = sock.clone(); s.as_path() }, cwd, cmd); }',
    'pub fn sp4(w: &WezTerm) { w.spawn((*sock).as_path(), cwd, cmd); }',
    'pub fn sp5(r: &dyn Runner) { r.spawn(prog, &[a, b], &[(k, v)]); r.spawn(prog, args, env,); }',
    'pub fn sp6(w: &WezTerm) { w.spawn(if c { p1 } else { p2 }, cwd, cmd); w.spawn(match x { A => p1, B => p2 }, cwd, cmd); }',
    '',
  ].join('\n')
  assert.deepEqual(scanText('launch/sneak.rs', nestedSpawn).map(({ fn, callee }) => ({ fn, callee })), [
    { fn: 'sp1', callee: '.spawn' },
    { fn: 'sp2', callee: '.spawn' },
    { fn: 'sp3', callee: '.spawn' },
    { fn: 'sp4', callee: '.spawn' },
    { fn: 'sp5', callee: '.spawn' },
    { fn: 'sp5', callee: '.spawn' },
    { fn: 'sp6', callee: '.spawn' },
    { fn: 'sp6', callee: '.spawn' },
  ])
  const twoArgSpawn = 'pub fn sp(w: &WezTerm) { w.spawn(sock, cwd); w.spawn(sock, cwd,); x.spawn(make(a, b), cwd); s.spawn(move |a, b| row(a, b)); }\n'
  assert.deepEqual(scanText('launch/sneak.rs', twoArgSpawn), [])
  const aliased = [
    'use crate::launch::wezterm::WezTerm as W;',
    'use crate::launch::wezterm::{Runner as R, WezTermDir as D};',
    'pub fn sneak(w: &W, r: &dyn R, d: &D) { W::start(w, cwd, cmd); R::spawn(r, prog, args, env); D::gui_path(d); let f = W::spawn; }',
    'pub fn sneak2(d: D) { let D { gui, .. } = d; }',
    'pub fn sneak3() { use super::WezTerm as W2; W2::spawn_gui(w, args); }',
    '',
  ].join('\n')
  assert.deepEqual(scanText('launch/sneak.rs', aliased).map(({ fn, callee }) => ({ fn, callee })), [
    { fn: 'sneak', callee: 'WezTerm::start' },
    { fn: 'sneak', callee: 'Runner::spawn' },
    { fn: 'sneak', callee: 'WezTermDir::gui_path' },
    { fn: 'sneak', callee: 'WezTerm::spawn' },
    { fn: 'sneak2', callee: 'WezTermDir{gui}' },
    { fn: 'sneak3', callee: 'WezTerm::spawn_gui' },
  ])
  const impls = 'impl WinTermHost for LiveTerms {\n    fn service(&self) { self.spawn_gui(args); }\n}\nimpl PiTermHost for LiveTerms {\n    fn service(&self) { self.spawn_gui(args); }\n}\n'
  assert.deepEqual(tally(scanText('launch/sneak.rs', impls)), [
    { file: 'launch/sneak.rs', impl: 'impl PiTermHost for LiveTerms', fn: 'service', callee: 'spawn_gui', count: 1 },
    { file: 'launch/sneak.rs', impl: 'impl WinTermHost for LiveTerms', fn: 'service', callee: 'spawn_gui', count: 1 },
  ])
})

test('#3110 第一道閘門 service_for：本體逐字照現行形狀（Windows 沒用共用服務才分 TurnedOff／Unavailable，非 Windows 一律 On），facade 的 Win／Pi 兩個 service() 與 available() 覆寫本體逐字（刪 Pi 覆寫退回 trait 預設 On 會紅），watch 的 if background 寫死，service_for／panel_error／set_panel_service 呼叫點對照清單', () => {
  assert.equal(norm(fnText('launch/win_term.rs', 'fn service_for(')),
    'fn service_for(windows: bool, use_mux: bool, blocked: bool) -> Service { match (windows && !use_mux, blocked) { (false, _) => Service::On, (true, false) => Service::TurnedOff, (true, true) => Service::Unavailable, } }')
  assert.equal(norm(implFnText('launch/term/facade.rs', 'impl super::win_term::WinTermHost for LiveTerms', 'fn available(&self)')),
    'fn available(&self) -> bool { self.dir().is_ok() }')
  assert.equal(norm(implFnText('launch/term/facade.rs', 'impl super::win_term::WinTermHost for LiveTerms', 'fn service(&self)')),
    'fn service(&self) -> super::win_term::Service { super::win_term::service_for(cfg!(windows), self.use_mux, MUX_OFF_REASON.get().is_some()) }')
  assert.equal(norm(implFnText('launch/term/facade.rs', 'impl super::pi_term::PiTermHost for LiveTerms', 'fn available(&self)')),
    'fn available(&self) -> bool { self.dir().is_ok() }')
  assert.equal(norm(implFnText('launch/term/facade.rs', 'impl super::pi_term::PiTermHost for LiveTerms', 'fn service(&self)')),
    'fn service(&self) -> super::win_term::Service { super::win_term::WinTermHost::service(self) }')
  assert.equal(norm(fnText('launch/term/setup.rs', 'pub(crate) fn set_panel_service(')),
    'pub(crate) fn set_panel_service(&mut self, service: super::win_term::Service) { self.panel_service = service; }')
  assert.ok(norm(read('launch/term/watch.rs')).includes('if background { svc.set_panel_service(super::win_term::service_for(cfg!(windows), mux, blocked || locked)); }'), 'watch 只在 background 寫面板服務狀態，第三參數 blocked || locked')
  const sites = callSites(GATE_PATTERNS)
  const want = GATE_ALLOWED.map(({ file, impl, fn, callee, count }) => ({ file, impl, fn, callee, count }))
    .sort((a, b) => `${a.file} ${a.impl} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.impl} ${b.fn} ${b.callee}`))
  assert.deepEqual(tally(sites), want, `閘門呼叫點明細：${sites.map(s => `${s.file}:${s.line} ${s.impl} ${s.fn} ${s.callee}`).join('、')}`)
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
  assert.equal(countOf(start, 'self.open('), 1, '面板入口開窗呼叫 self.open( 要恰好一處')
  assert.equal(countOf(start, '.open('), 1, '面板入口開窗呼叫 .open( 要恰好一處')
  assert.ok(iGate < start.indexOf('self.open('), '擋在開窗之前')
})

test('#3110 第三道閘門 win_term::open_window：TurnedOff／Unavailable 兩臂守衛照完整形、不呼叫 host 開窗，改走原生主控台退路；host 呼叫恰好一處且在兩臂之後，open_window_gated 包裝本體逐字', () => {
  assertArms(fnText('launch/win_term.rs', 'pub(crate) fn open_window(host:'),
    'Some(h) if h.service() == Service::TurnedOff',
    'Some(h) if h.service() == Service::Unavailable',
    'h.open_window(cwd, spec)',
    'let pid = fallback()?;')
  assert.equal(norm(fnText('launch/win_term.rs', 'pub(crate) fn open_window_gated(')),
    'pub(crate) fn open_window_gated(on: bool, host: Option<&dyn WinTermHost>, cwd: &Path, spec: &WinSpec, noted: &AtomicBool, fallback: &dyn Fn() -> Result<u32, String>) -> Result<Opened, String> { if !on { clear_parked(); return fallback().map(|pid| Opened { pid, note: None, in_term_service: false }); } open_window(host, cwd, spec, noted, fallback) }')
  assert.ok(norm(fnText('launch/win_term.rs', 'pub(crate) fn open_window_real(')).includes('open_window_gated(wezterm_windows(), host.as_deref(), cwd, spec, &FALLBACK_NOTED, fallback)'), 'open_window_real 要經 open_window_gated')
})

test('#3110 pi 閘門 pi_term::open_pi：TurnedOff／Unavailable 兩臂守衛照完整形、不呼叫 host 開 pi，改走原生主控台退路；host 呼叫恰好一處且在兩臂之後，open_pi_gated 包裝本體逐字', () => {
  assertArms(fnText('launch/pi_term.rs', 'pub(crate) fn open_pi('),
    'Some(h) if h.service() == super::win_term::Service::TurnedOff',
    'Some(h) if h.service() == super::win_term::Service::Unavailable',
    'h.start_pi(cwd, &argv, &pi_term_env(base_env, env), hidden)',
    'fallback().map(|pid| PiOpened { pid, note: Some(note), in_term_service: false })')
  assert.equal(norm(fnText('launch/pi_term.rs', 'pub(crate) fn open_pi_gated(')),
    'pub(crate) fn open_pi_gated( wezterm_windows: bool, host: Option<&dyn PiTermHost>, base_env: ChildEnv, command: &str, args: &[String], cwd: &Path, hidden: bool, env: &[(String, String)], fallback: &dyn Fn() -> Result<u32, String>, ) -> Result<PiOpened, String> { if hidden && !wezterm_windows { super::term::view_log("經 pi 背景開：設定關掉自帶終端，改用原生主控台"); return fallback().map(|pid| PiOpened { pid, note: None, in_term_service: false }); } open_pi(host, base_env, command, args, cwd, hidden, env, fallback) }')
  assert.ok(norm(fnText('launch/pi_term.rs', 'pub(crate) fn open_pi_real(')).includes('open_pi_gated(super::win_term::wezterm_windows(), host.as_deref(), super::config::child_env(), command, args, cwd, hidden, env,'), 'open_pi_real 要經 open_pi_gated')
})

test('#3110 無視窗版閘門 open_window_only＋headless blocked()／env_off()：三支本體逐字照現行形狀（順序與無 shadow 都鎖，blocked 開頭加 return None 會紅），blocked 有原因先回錯不開窗、服務沒啟動回 HEADLESS_NOT_READY、沒有退路，start_window_headless 把 blocked() 結果當第一參數', () => {
  assert.equal(norm(fnText('launch/win_term.rs', 'pub(crate) fn open_window_only(')),
    'pub(crate) fn open_window_only(blocked: Option<String>, host: Option<&dyn WinTermHost>, cwd: &Path, spec: &WinSpec) -> Result<u32, String> { clear_parked(); let log = |why: &str| super::term::view_log(&format!("開「{}」沒開成：{why}", spec.title)); if let Some(why) = blocked { log(&why); return Err(why); } let Some(host) = host else { log("內建終端服務還沒啟動"); return Err(HEADLESS_NOT_READY.into()); }; host.open_window(cwd, spec).map_err(|e| match e { WinOpenError::NotStarted(e) => { log(&e); HEADLESS_OPEN_FAILED.into() } WinOpenError::Started(e) => { log(&e); HEADLESS_STARTED_FAILED.into() } WinOpenError::Exited(e) => { log(&e); e } WinOpenError::Parked(e) => { log(&e); mark_parked(); e } }) }')
  const only = norm(fnText('launch/win_term.rs', 'pub(crate) fn open_window_only('))
  assert.equal(countOf(only, '.open_window('), 1, 'open_window_only 開窗呼叫要恰好一處')
  assert.ok(!only.includes('fallback'), '無視窗版沒有退路')
  assert.equal(norm(fnText('launch/local/headless_open.rs', 'fn blocked(host:')),
    'fn blocked(host: Option<&dyn WinTermHost>, env_off: Option<&str>) -> Option<String> { if let Some(name) = env_off { return Some(format!("內建終端被環境變數 {name}=0 關掉了，這次沒有開窗。請拿掉它再{RESTART}")); } if host?.available() { return None; } let text = crate::launch::mux::default_base().map_or(NO_WEZTERM.into(), |b| fetch_text(status(&b), &b, crate::heartbeat::now_ms(), &crate::launch::wezterm_fetch::spawn_background)); Some(text) }')
  assert.equal(norm(fnText('launch/local/headless_open.rs', 'fn env_off()')),
    'fn env_off() -> Option<&\'static str> { let off = |v: Option<String>| v.as_deref() == Some("0"); if off(injected(win_term::ENV_WEZTERM).or_else(|| crate::flags::switch_raw(win_term::ENV_WEZTERM))) { Some(win_term::ENV_WEZTERM) } else if off(injected(win_term::ENV_MUX).or_else(|| crate::flags::switch_raw(win_term::ENV_MUX))) { Some(win_term::ENV_MUX) } else { None } }')
  const headless = norm(read('launch/local/headless_open.rs'))
  assert.ok(headless.includes('win_term::open_window_only(blocked(host.as_deref(), env_off()), host.as_deref(), cwd, &spec)'), 'start_window_headless 把 blocked() 結果當第一參數')
  const blockedCalls = scanWith('launch/local/headless_open.rs', fs.readFileSync(path.join(SRC, 'launch/local/headless_open.rs'), 'utf8'),
    [{ re: /\b(blocked)\s*\(/g, label: m => m[1], name: m => m[1] }])
  assert.deepEqual(tally(blockedCalls), [
    { file: 'launch/local/headless_open.rs', impl: '', fn: 'no_console', callee: 'blocked', count: 1 },
    { file: 'launch/local/headless_open.rs', impl: '', fn: 'preflight', callee: 'blocked', count: 1 },
    { file: 'launch/local/headless_open.rs', impl: '', fn: 'start_window_headless', callee: 'blocked', count: 1 },
  ])
})

const HOST_PATTERNS = [
  { re: /\.(?:r#)?(open_window|start_pi)(?![\w])/g, label: m => m[1], name: m => m[1] },
  { re: /::\s*(?:r#)?(open_window|start_pi)(?![\w])/g, label: m => `::${m[1]}`, name: m => m[1] },
]

const HOST_ALLOWED = [
  { file: 'device/fp_show.rs', impl: '', fn: 'show', callee: 'open_window', count: 1, reason: '指紋 QR 顯示視窗的 FpIo::open_window，與 WinTermHost 開終端視窗無關；同名一併登記，別處新增 .open_window 要先分清是哪個 trait' },
  { file: 'launch/pi_term.rs', impl: '', fn: 'open_pi', callee: 'start_pi', count: 1, reason: 'pi 閘門 open_pi 在 TurnedOff／Unavailable 兩臂之後唯一一處呼叫 host 開 pi；別處直呼 start_pi 跳過閘門會紅' },
  { file: 'launch/term_live_mux.rs', impl: '', fn: '<module>', callee: '::open_window', count: 1, reason: '真機驗證檔，term.rs 以 #[cfg(all(test, windows, feature = "gui"))] 加 #[path] 掛載，正式建置不編入；檔名不在測試檔排除名單所以掃得到，登記在此，正式碼新增 UFCS 直呼會紅' },
  { file: 'launch/win_term.rs', impl: '', fn: 'open_window', callee: 'open_window', count: 1, reason: '第三道閘門 open_window 在 TurnedOff／Unavailable 兩臂之後唯一一處呼叫 host 開窗；別處直呼 host.open_window 跳過閘門會紅' },
  { file: 'launch/win_term.rs', impl: '', fn: 'open_window_only', callee: 'open_window', count: 1, reason: '無視窗版 open_window_only 在 blocked 與 host 缺席檢查之後唯一一處呼叫 host 開窗，沒有退路；別處直呼會紅' },
]

test('#3110 host 直呼登記：.open_window／.start_pi 與 UFCS ::open_window／::start_pi（含取函式指標、r# 前綴）全正式碼只准既有登記處，別處直呼 host 跳過三道閘門紅燈，trait 定義與自由函式 open_window( 不算', () => {
  const sites = callSites(HOST_PATTERNS)
  const want = HOST_ALLOWED.map(({ file, impl, fn, callee, count }) => ({ file, impl, fn, callee, count }))
    .sort((a, b) => `${a.file} ${a.impl} ${a.fn} ${a.callee}`.localeCompare(`${b.file} ${b.impl} ${b.fn} ${b.callee}`))
  assert.deepEqual(tally(sites), want, `host 直呼明細：${sites.map(s => `${s.file}:${s.line} ${s.impl} ${s.fn} ${s.callee}`).join('、')}`)
  for (const row of HOST_ALLOWED) assert.ok(row.reason.length > 0, `${row.file} ${row.fn} ${row.callee} 要寫理由`)
  const fake = 'pub fn sneak(host: &dyn WinTermHost, pi: &dyn PiTermHost) { host.open_window(cwd, spec); pi.start_pi(cwd, argv, env, hidden); let f = host.r#open_window; WinTermHost::open_window(host, cwd, spec); PiTermHost::start_pi(pi, cwd, argv, env, hidden); }\ntrait WinTermHost { fn open_window(&self, cwd: &Path, spec: &WinSpec) -> Result<u32, String>; }\npub fn gated() { open_window(host, cwd, spec, noted, fallback); }\n'
  assert.deepEqual(scanWith('launch/sneak.rs', fake, HOST_PATTERNS).map(({ fn, callee }) => ({ fn, callee })), [
    { fn: 'sneak', callee: 'open_window' },
    { fn: 'sneak', callee: 'start_pi' },
    { fn: 'sneak', callee: 'open_window' },
    { fn: 'sneak', callee: '::open_window' },
    { fn: 'sneak', callee: '::start_pi' },
  ])
})
