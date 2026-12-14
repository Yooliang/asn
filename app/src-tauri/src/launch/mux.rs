//! 0.2.0 B2a：每個使用者一個 wezterm-mux-server 的生命週期（起、試連、停）。規格見 docs/design/WEZTERM.md 第十一節。
//! 這張只放生命週期，還沒有呼叫點接上（開窗格、讀畫面、送字在 B2b，看畫面的 GUI 在 B2c）。
//!
//! 守則（B0 實測結論）：
//! - 每條 cli 都帶 `--no-auto-start` 並明給 `WEZTERM_UNIX_SOCKET`：cli 連不上時預設會自己起一個 mux，而且同一個 socket
//!   起第二個 mux 會把 socket 搶走，前一個 mux 的窗格就再也連不到。
//! - 起之前先試連；連不上才拿啟動鎖起新的，拿到鎖後再試連一次；pid 檔記著的 mux 還活著（建立時間對得上）就等它，絕不起第二個。
//! - mux 用脫離的方式啟動（新程序群組、盡量脫離 Job Object、標準輸入輸出全接 null），ASN 結束時不會帶走它。
//! - 窗格 0：mux 一啟動就自己開一個窗格 0，繼承 mux 的完整環境。我們讓它跑 `cmd /c exit` 立刻結束：
//!   實測窗格 0 結束後 mux 照樣活著、窗格編號不會重用（之後開的是 1、2…），所以夥伴不可能拿到 0，也不留常駐的 cmd。
//!   開窗格因此一律要帶 `--new-window`（沒有任何窗格時，不帶會報「不知道目前是哪個窗格」）。
//! - 沒有夥伴了：ASN 自己收掉空的 mux（`stop_if_empty`），查不準就留著；有夥伴時不動（設計 11.2-7）
//! - 停 mux 只由 ASN 明確呼叫（會把底下所有夥伴窗格一起結束），呼叫前先用 `pane_count` 告訴使用者會中斷幾個。
//!
//! 接受的風險：WezTerm 會把 `WEZTERM_UNIX_SOCKET`、`WEZTERM_PANE` 設進每個窗格，所以夥伴程序知道 socket 在哪，
//! 能讀別的夥伴的畫面、也能送字過去。同一個使用者的程序本來就連得到這個 socket，不是新的邊界；環境白名單擋不住這件事。
//! 我們自己不把 socket 路徑加進任何白名單（`cli_env` 只給下 cli 的那個程序用）。
#![cfg(desktop)]

use super::wezterm::{RunOutput, Runner, CANNOT_RUN};
use crate::env_table::EnvVars;
use std::path::{Path, PathBuf};
use std::time::Duration;

mod stuck;
pub use stuck::{Disposal, Probe};

#[cfg(windows)]
pub const MUX_EXE: &str = "wezterm-mux-server.exe";
/// 其他平台（Linux）：執行檔沒有副檔名，和 wezterm（cli）放在同一個資料夾
#[cfg(not(windows))]
pub const MUX_EXE: &str = "wezterm-mux-server";
/// ASN 自己停 mux 時留的記號（`<程序編號> <毫秒>`）：之後 mux 不見了，監看（`mux_watch`）才知道是我們收的，不是掛掉
pub const STOPPED_FILE: &str = "stopped";
/// socket 路徑上限：WezTerm 在 Windows 上也走 AF_UNIX，`sun_path` 是 108 位元組（含結尾）。實測 126 字元起不來
pub const SOCK_MAX: usize = 100;
/// 等新起的 mux 開始接受連線
pub const START_WAIT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(200);
/// 剛起的 mux 查建立時間的重試次數
const BIRTH_RETRIES: u32 = 5;
/// 結束程序之後，等它真的消失的次數（每次隔 `POLL`）。Windows 結束程序是非同步的，立刻查可能還在
const GONE_RETRIES: u32 = 10;
/// 告訴 mux-server 心跳檔位置的環境變數（舊版或上游原版的 mux-server 不認得，會直接忽略）
pub const HEARTBEAT_ENV: &str = "ASN_MUX_HEARTBEAT";
const HEARTBEAT_FILE: &str = "heartbeat.json";
const CLI_TIMEOUT: Duration = Duration::from_secs(10);
/// 啟動鎖的內容還沒寫好（空的或看不懂）超過這麼久，才當作寫鎖的程序起到一半當掉了
const LOCK_STALE: Duration = Duration::from_secs(60);
/// 開窗格結果不確定之後，多久內不收空 mux（比 cli 逾時長很多，窗格來得及出現在清單上）
const SPAWN_UNSURE_HOLD: Duration = Duration::from_secs(600);
/// 窗格 0 跑的程式：立刻結束（見檔頭）
#[cfg(windows)]
const PANE0: [&str; 3] = ["cmd.exe", "/c", "exit"];
/// 其他平台：沒有 cmd，用 POSIX 一定有的 sh，同樣立刻結束
#[cfg(not(windows))]
const PANE0: [&str; 3] = ["/bin/sh", "-c", "exit 0"];

/// mux 的檔案：`<資料夾>\sock`（socket）、`mux.lua`（只設 socket 位置的設定檔）、`mux.pid`、`start.lock`
#[derive(Debug, Clone, PartialEq)]
pub struct MuxPaths {
    pub dir: PathBuf,
    pub sock: PathBuf,
    pub config: PathBuf,
    pub pid: PathBuf,
    pub lock: PathBuf,
    /// 開窗格與收空 mux 互斥的鎖（`Mux::open_lock`、`stop_if_empty`）
    pub open_lock: PathBuf,
}

/// mux 檔案的上層資料夾：Windows 是 `%LOCALAPPDATA%`；其他平台（Linux）是 `$XDG_DATA_HOME`（要是絕對路徑），
/// 沒設就 `$HOME/.local/share`。找不到回 None。正式程式一律從這裡取，不各自讀環境變數
#[cfg(all(windows, not(test)))]
pub fn default_base() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}
#[cfg(all(not(windows), not(test)))]
pub fn default_base() -> Option<PathBuf> {
    let absolute = |v: std::ffi::OsString| {
        let p = PathBuf::from(v);
        p.is_absolute().then_some(p)
    };
    std::env::var_os("XDG_DATA_HOME").and_then(absolute).or_else(|| std::env::var_os("HOME").and_then(absolute).map(|h| h.join(".local").join("share")))
}

/// 測試中的 default_base：永遠回暫存資料夾，絕不解析到本機真正的 %LOCALAPPDATA%／XDG（見 test_guard）
#[cfg(test)]
pub fn default_base() -> Option<PathBuf> {
    Some(crate::test_guard::mux_base())
}

/// 固定放短路徑：`<default_base>\ASN\m`（Windows 就是 `%LOCALAPPDATA%\ASN\m`）。路徑太長就拒絕（WezTerm 起不來，還會留下看不懂的錯）
pub fn paths(local_app_data: &Path) -> Result<MuxPaths, String> {
    #[cfg(test)]
    crate::test_guard::assert_not_real(local_app_data, "mux::paths");
    let dir = local_app_data.join("ASN").join("m");
    let sock = dir.join("sock");
    if sock.as_os_str().len() >= SOCK_MAX {
        return Err(format!("終端服務的連線檔路徑太長（長度 {}，上限 {}），請把使用者資料夾放到短一點的路徑", sock.as_os_str().len(), SOCK_MAX - 1));
    }
    Ok(MuxPaths { config: dir.join("mux.lua"), pid: dir.join("mux.pid"), lock: dir.join("start.lock"), open_lock: dir.join("open.lock"), sock, dir })
}

/// 每個窗格的捲動紀錄上限。3500 就是 WezTerm 的預設值，不改變現有行為，只是明寫出來：服務可以連跑好幾天，上限要有固定的數字。
/// 之後要調就改這裡。已經在跑的終端服務不會重讀設定，新值要等服務下次重起才生效。
pub const SCROLLBACK_LINES: u32 = 3500;

/// 只設 socket 位置與「程式結束後窗格留著」的設定檔（exit_behavior 跟第 1 階段的隔離設定一樣，當掉的窗格還看得到最後的畫面）。exit_behavior_messaging = "None"：結束時不要讓 WezTerm 把整串包裝指令（-EncodedCommand base64，長指令數百行）印進畫面，會擠掉結束標記。用 Lua 長字串放路徑（不需要跳脫）；路徑裡若剛好有收尾記號就加等號層級避開
///
/// automatically_reload_config = false：設定檔所在資料夾還放著心跳檔、連線檔、pid 檔，它們一變動 WezTerm 就會重讀設定並留下控制代碼（#2427）。服務與看畫面都不需要自動重讀，ASN 改設定時本來就靠重起服務生效。
pub fn config_text(sock: &Path) -> String {
    let s = sock.to_string_lossy();
    let mut eq = String::new();
    while s.contains(&format!("]{eq}]")) {
        eq.push('=');
    }
    // no_serve_automatically：`wezterm connect` 不吃 --no-auto-start，連不上時預設會自己起一個 mux；
    // 看畫面的 GUI 若這樣起出第二個 mux，unview 結束 GUI 時還會連它的窗格一起砍掉（#615 審查）
    format!("-- ASN 產生的終端服務設定（只設連線檔位置），請勿手改\nreturn {{ automatically_reload_config = false, exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", scrollback_lines = {SCROLLBACK_LINES}, unix_domains = {{ {{ name = 'asn', socket_path = [{eq}[{s}]{eq}], no_serve_automatically = true }} }} }}\n")
}

/// 下 cli 的程序的環境：只有白名單（`child_env` 的結果）加上 socket 位置
pub fn cli_env(base: &EnvVars, sock: &Path) -> EnvVars {
    let mut env = base.clone();
    env.insert("WEZTERM_UNIX_SOCKET".into(), sock.to_string_lossy().into_owned());
    env
}

/// 每條 cli 的參數：一律 `cli --no-auto-start <子命令…>`
/// 終端服務心跳檔（#1897）：與 `sock`、`mux.pid` 同資料夾。服務自己寫它；ASN 只負責給位置與清掉舊檔
pub fn heartbeat_path(dir: &Path) -> PathBuf {
    dir.join(HEARTBEAT_FILE)
}

/// 起終端服務那一次的環境：白名單環境加上心跳檔位置。只給 mux-server 用，絕不能放進 `base_env`
/// （它同時是 cli 與所有窗格的環境來源，窗格裡的程式不該看到這個變數）
pub fn server_env(base: &EnvVars, dir: &Path) -> EnvVars {
    let mut e = base.clone();
    e.insert(HEARTBEAT_ENV.to_string(), heartbeat_path(dir).to_string_lossy().into_owned());
    e
}

pub fn cli_args(sub: &[&str]) -> Vec<String> {
    ["cli", "--no-auto-start"].iter().chain(sub.iter()).map(|s| s.to_string()).collect()
}

/// 新窗格的大小（#597）。大小是下 `cli spawn` 那一方用自己的設定算的，mux 設定檔的 initial_cols 只作用在窗格 0；
/// 開窗之後 CLI 改不了（`adjust-pane-size` 對單獨的窗格沒有作用）。沒帶就是 80x24，Claude 太窄
pub const PANE_COLS: u16 = 120;
pub const PANE_ROWS: u16 = 40;

/// 開窗格的 cli 參數：`--config` 要放在 `cli` 前面
pub fn spawn_args(sub: &[&str]) -> Vec<String> {
    let size = [format!("initial_cols={PANE_COLS}"), format!("initial_rows={PANE_ROWS}")];
    let mut args = Vec::new();
    for v in size {
        args.push("--config".to_string());
        args.push(v);
    }
    args.extend(cli_args(sub));
    args
}

/// 起 mux 的參數：指定只設 socket 的設定檔，窗格 0 跑立刻結束的程式
pub fn server_args(config: &Path) -> Vec<String> {
    let mut a = vec!["--config-file".to_string(), config.to_string_lossy().into_owned(), "--".to_string()];
    a.extend(PANE0.iter().map(|s| s.to_string()));
    a
}

fn tries(d: Duration) -> u32 {
    (d.as_millis() / POLL.as_millis()) as u32
}

/// 讀 pid 檔：`<pid> <建立時間毫秒>`
fn read_pid(p: &Path) -> Option<(u32, u64)> {
    let t = std::fs::read_to_string(p).ok()?;
    let mut it = t.split_whitespace();
    Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
}

#[derive(Debug, PartialEq)]
pub enum Ensure {
    /// 已經有活著的 mux，沿用
    Reused,
    /// 這次起了新的
    Started { pid: u32 },
}

/// `wait_alive` 的結果：連上了、一直連不上、或指令一直沒送出（沒測成）
#[derive(Debug, PartialEq, Eq)]
enum Wait {
    Up,
    Down,
    Unsure,
}

/// 等服務起來時，容忍「沒測成」（指令沒送出）的次數上限
const UNSURE_MAX: u32 = 3;

/// 清單指令送出了、但連不上終端服務（它沒有在回應）時的原因字樣（數窗格數 `pane_count` 與重啟核對共用）
pub const NOT_RUNNING: &str = "終端服務沒有在跑";

pub struct Mux<'a> {
    pub runner: &'a dyn Runner,
    /// wezterm.exe（cli）
    pub cli: PathBuf,
    /// wezterm-mux-server.exe
    pub server: PathBuf,
    pub paths: MuxPaths,
    /// 白名單環境（正式＝`child_env`）
    pub base_env: EnvVars,
}

impl Mux<'_> {
    fn cli(&self, sub: &[&str]) -> Result<RunOutput, String> {
        let run = || self.runner.run(&self.cli, &cli_args(sub), &cli_env(&self.base_env, &self.paths.sock), CLI_TIMEOUT);
        // 沒有 pid 檔＝沒起過（或 ASN 自己收掉了，stop 會刪檔）：連不上是正常的。掛掉的服務 pid 檔還在，照常算失敗（#2964）
        if self.recorded().is_none() {
            super::cli_gate::not_up_yet(run)
        } else {
            run()
        }
    }

    /// 連得上就是活著（`--no-auto-start`，連不上不會順手起一個）
    pub fn alive(&self) -> bool {
        self.alive_probe() == Probe::Up
    }

    /// 同 [`Self::alive`]，但分得出「cli 根本跑不起來」（缺檔、被擋、權限）：那不是「連不上」，不能拿來當 mux 卡死的證據（卡死處置用）
    pub fn alive_probe(&self) -> Probe {
        match self.cli(&["list", "--format", "json"]) {
            Ok(o) if o.success => Probe::Up,
            Err(e) if e.starts_with(CANNOT_RUN) => Probe::CannotRun(e),
            // 排隊等不到位子、被暫停略過：指令根本沒送出，沒測成，不是連不上
            Err(e) if super::cli_gate::not_sent(&e) => Probe::Inconclusive(e),
            // 連線逾時、cli 回錯：都算連不上
            _ => Probe::Down,
        }
    }

    /// 目前有幾個窗格（停 mux 前告訴使用者會中斷幾個夥伴）
    pub fn pane_count(&self) -> Result<usize, String> {
        let o = self.cli(&["list", "--format", "json"])?;
        if !o.success {
            return Err(NOT_RUNNING.into());
        }
        let v: serde_json::Value = serde_json::from_str(&o.stdout).map_err(|_| "終端服務回的清單看不懂".to_string())?;
        // 只數夥伴的窗格（workspace asn-N）。mux.lua 有 exit_behavior = "Hold"，窗格 0 的 cmd 結束後畫面會留著（workspace default），
        // 不是夥伴，不算（B2c 實測）。格式不對一律算看不懂：回 0 會被當成沒有夥伴
        let rows = v.as_array().ok_or("終端服務回的清單看不懂")?;
        let mut n = 0;
        for p in rows {
            let w = p.get("workspace").and_then(|w| w.as_str()).ok_or("終端服務回的清單看不懂")?;
            n += usize::from(w.starts_with("asn-"));
        }
        Ok(n)
    }

    /// 除了窗格 0（mux 自己開的那個）沒有別的窗格。不看 workspace：不是我們開的窗格也不該被一起收掉
    fn only_pane_zero(&self) -> Result<bool, String> {
        let o = self.cli(&["list", "--format", "json"])?;
        if !o.success {
            return Err("終端服務沒有在跑".into());
        }
        let v: serde_json::Value = serde_json::from_str(&o.stdout).map_err(|_| "終端服務回的清單看不懂".to_string())?;
        let rows = v.as_array().ok_or("終端服務回的清單看不懂")?;
        for p in rows {
            if p.get("pane_id").and_then(|x| x.as_u64()).ok_or("終端服務回的清單看不懂")? != 0 {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// 下 spawn 逾時或回的東西看不懂：窗格可能已經開了或還在開。記下來，[`SPAWN_UNSURE_HOLD`] 內不收空 mux
    pub fn note_spawn_unsure(&self) {
        if let Err(e) = std::fs::write(self.paths.dir.join("spawn-unsure"), "") {
            // 記號沒寫成：收空 mux 那邊就擋不住了，至少留下線索
            let line = format!("終端服務：開窗格的結果不確定，但記號寫不進去：{e}");
            elog!("{line}");
            note(&self.paths.dir, &line);
        }
    }

    fn spawn_unsure(&self) -> bool {
        let Ok(t) = std::fs::metadata(self.paths.dir.join("spawn-unsure")).and_then(|m| m.modified()) else { return false };
        // 檔案時間在未來（時鐘被調過）也當作還沒過
        t.elapsed().map_or(true, |age| age < SPAWN_UNSURE_HOLD)
    }

    /// 開窗格前拿的鎖，spawn 完才放：這段期間 `stop_if_empty` 不會動手，不會關到正要開的窗格。拿不到回錯（不開）
    pub fn open_lock(&self) -> Result<impl Sized, String> {
        env::make_dir(&self.paths.dir)?;
        StartLock::acquire(&self.paths.open_lock, self.runner)
    }

    /// 沒有夥伴就收掉這個資料夾記的 mux（設計 11.2-7）。只查一次、不重試，也不等鎖；任何一項查不準都留著：
    /// pid 檔的編號、建立時間、執行檔路徑都要對得上，清單要讀得懂而且夥伴窗格數是 0。回傳有沒有停
    pub fn stop_if_empty(&self, reason: &str) -> bool {
        let Some(pid) = self.recorded_alive() else { return false };
        // 編號和建立時間對得上還不夠：路徑不是這個資料夾的 mux 執行檔（查不到也算）就不是我們的
        if !self.runner.exe_path(pid).is_some_and(|p| is_server_image(&p, &self.server)) {
            return false;
        }
        // 有人正在開窗格：不等，這次不收
        let Ok(_lock) = StartLock::try_acquire(&self.paths.open_lock, self.runner) else { return false };
        // 開窗格逾時過：窗格可能還在開，先不收。要在拿到鎖之後查：開窗的一方是放鎖前才寫記號
        if self.spawn_unsure() {
            return false;
        }
        if self.only_pane_zero() != Ok(true) {
            return false;
        }
        // 拿到鎖之後再核對一次：等鎖與查清單的這段時間，pid 檔記的可能已經換了
        if self.recorded_alive() != Some(pid) {
            return false;
        }
        let line = format!("終端服務：沒有夥伴了，停掉空的終端服務（程序 {pid}，{reason}）");
        elog!("{line}");
        note(&self.paths.dir, &line);
        match self.stop() {
            Ok(()) => true,
            Err(e) => {
                // 上一行只說「要停」；沒停成要接著記一行，不然 mux.log 讀起來像是停了（#596）
                let fail = format!("終端服務：沒有停掉（程序 {pid}）：{e}");
                elog!("{fail}");
                note(&self.paths.dir, &fail);
                false
            }
        }
    }

    /// 刪掉舊的心跳檔（含寫到一半的 .tmp）：新 mux 起來前、結束 mux 時都要清，才不會把舊檔讀成新服務的心跳。
    /// 檔案本來就不存在不算失敗；刪不掉只記 log，不影響起、停（沒有心跳就走舊的判斷）
    fn clear_heartbeat(&self) {
        let hb = heartbeat_path(&self.paths.dir);
        let tmp = hb.with_file_name(format!("{HEARTBEAT_FILE}.tmp"));
        for f in [hb, tmp] {
            if let Err(e) = std::fs::remove_file(&f) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    let line = format!("終端服務：舊的心跳檔沒刪掉（{}）：{e}", f.display());
                    elog!("{line}");
                    note(&self.paths.dir, &line);
                }
            }
        }
    }

    /// pid 檔記的 mux 還活著（建立時間對得上，防程式編號被回收）
    fn recorded_alive(&self) -> Option<u32> {
        let (pid, at) = read_pid(&self.paths.pid)?;
        (self.runner.started_ms(pid) == Some(at)).then_some(pid)
    }

    /// 開窗格時用：pid 檔記的 mux 還活著（建立時間對得上）就回（程序編號, 建立時間）；否則 None。
    /// 窗格的 Window 就是用這組值記錄 mux（見 wezterm::Window::mux），認領時再核對一次
    ///
    /// 建立時間查得到不代表還活著（#1818）：Windows 的程序結束後，只要還有人握著它的 handle（ASN 自己為了讀結束碼握著的那一個就是），
    /// OpenProcess 照樣成功、建立時間照樣讀得到。所以還要確認程序沒有結束；不然崩潰後的 mux 會一直被當成活著，監看永遠不下結論
    pub fn live_pid(&self) -> Option<(u32, u64)> {
        let (pid, at) = read_pid(&self.paths.pid)?;
        (self.runner.started_ms(pid) == Some(at) && self.runner.alive(pid)).then_some((pid, at))
    }

    /// pid 檔裡記的（程序編號, 建立時間），不管程序還在不在（#1887：監看用來對照記著的 mux）
    pub fn recorded(&self) -> Option<(u32, u64)> {
        read_pid(&self.paths.pid)
    }

    /// 每隔 `POLL` 試連一次，最多 `d`（用次數算，等待一律經過 runner.sleep，測試不真的等）
    ///
    /// 「沒測成」（指令沒送出）不算一次失敗，但最多容忍 [`UNSURE_MAX`] 次（每次可能排隊等 20 秒），超過就回 `Unsure`，不繼續空等
    fn wait_alive(&self, d: Duration) -> Wait {
        let (mut left, mut unsure) = (tries(d), 0u32);
        loop {
            match self.alive_probe() {
                Probe::Up => return Wait::Up,
                Probe::Inconclusive(_) => {
                    unsure += 1;
                    if unsure >= UNSURE_MAX {
                        return Wait::Unsure;
                    }
                }
                Probe::Down | Probe::CannotRun(_) => {
                    if left == 0 {
                        return Wait::Down;
                    }
                    left -= 1;
                }
            }
            self.runner.sleep(POLL);
        }
    }

    /// 先試連一次：連得上＝`Ok(true)`、連不上＝`Ok(false)`、沒測成（指令沒送出）＝錯誤（不能當成服務沒在跑而去起新的）
    fn alive_or_unsure(&self) -> Result<bool, String> {
        match self.alive_probe() {
            Probe::Up => Ok(true),
            Probe::Inconclusive(e) => Err(format!("終端服務暫時忙碌，這次沒有確認連線（{e}）；請稍後再試")),
            Probe::Down | Probe::CannotRun(_) => Ok(false),
        }
    }

    /// 確保有一個 mux：先試連；連不上才拿啟動鎖、再試連一次、看 pid 檔記的那個是不是還在起，都不是才起新的
    pub fn ensure(&self) -> Result<Ensure, String> {
        if self.alive_or_unsure()? {
            return Ok(Ensure::Reused);
        }
        env::make_dir(&self.paths.dir)?;
        let _lock = StartLock::acquire(&self.paths.lock, self.runner)?;
        if self.alive_or_unsure()? {
            return Ok(Ensure::Reused);
        }
        // 要看程序真的還在（#1867）：只看建立時間的話，剛被收掉、但 ASN 自己還握著 handle 的 mux 會被當成「別人剛起」，
        // 白等 15 秒再報錯，換班接手開的新視窗就因此退回原生主控台
        if self.live_pid().is_some() {
            // 別的 ASN 剛起、還沒開始接受連線：等它，不起第二個
            return match self.wait_alive(START_WAIT) {
                Wait::Up => Ok(Ensure::Reused),
                Wait::Unsure => Err("終端服務暫時忙碌，這次沒有確認連線；請稍後再試".into()),
                Wait::Down => Err("終端服務已經在啟動，但一直連不上；請稍後再試".into()),
            };
        }
        std::fs::write(&self.paths.config, config_text(&self.paths.sock)).map_err(|e| format!("寫入終端服務設定失敗：{e}"))?;
        // 持著啟動鎖、確定要起新的了：先清舊心跳檔（#1897）
        self.clear_heartbeat();
        let pid = self.runner.spawn_detached(&self.server, &server_args(&self.paths.config), &server_env(&self.base_env, &self.paths.dir))?;
        // 查不到建立時間就寫不了 pid 檔，之後停不了它、起不來也清不掉，會成為孤兒：短暫重試，還是查不到就結束它
        // （剛起的這一刻編號不可能已經被回收）
        let mut at = self.runner.started_ms(pid);
        for _ in 0..BIRTH_RETRIES {
            if at.is_some() {
                break;
            }
            self.runner.sleep(POLL);
            at = self.runner.started_ms(pid);
        }
        let Some(at) = at else {
            self.runner.kill_tree(pid);
            self.clear_heartbeat();
            return Err("終端服務起來了，但查不到它的建立時間，無法確認之後停的是同一個，已結束它".into());
        };
        let _ = std::fs::write(&self.paths.pid, format!("{pid} {at}"));
        // 剛起的服務還沒開始接受連線也是正常的（#2964）；一直連不上在下面記一行
        match super::cli_gate::not_up_yet(|| self.wait_alive(START_WAIT)) {
            Wait::Up => {
                // 窗格 0 的 cmd 已經結束，但 Hold 讓它的畫面留著：關掉（剛起的 mux 只有這一個窗格，不會關到夥伴；失敗也無妨）
                let _ = self.cli(&["kill-pane", "--pane-id", "0"]);
                return Ok(Ensure::Started { pid });
            }
            // 指令沒送出、沒測成：不能當成起不來而結束剛起的服務（它可能好好的），留著記錄讓下次接手
            Wait::Unsure => return Err("終端服務已經起來，但暫時忙碌、這次沒有確認連線；請稍後再試".into()),
            Wait::Down => {}
        }
        // 起不來：只清自己剛起的那一個（建立時間對得上才動）
        if self.runner.started_ms(pid) == Some(at) {
            self.runner.kill_tree(pid);
        }
        let _ = std::fs::remove_file(&self.paths.pid);
        self.clear_heartbeat();
        let line = format!("終端服務起不來（{} 秒內都連不上）", START_WAIT.as_secs());
        elog!("{line}");
        note(&self.paths.dir, &line);
        Err(line)
    }

    /// 停 mux：只停 pid 檔記的那一個、建立時間對得上才動。底下所有夥伴窗格會一起結束；呼叫前要先用 `pane_count` 講清楚
    pub fn stop(&self) -> Result<(), String> {
        let Some(pid) = self.recorded_alive() else { return Err(super::mux_restart::STOP_NOT_RUNNING.into()) };
        // 先留記號再結束：監看在結束之後的下一輪看到 mux 不見，要查得到這是我們收的
        let _ = std::fs::write(self.paths.dir.join(STOPPED_FILE), format!("{pid} {}", crate::heartbeat::now_ms()));
        let at = read_pid(&self.paths.pid).map(|(_, at)| at);
        self.runner.kill_tree(pid);
        // 結束失敗不能當成功（#596）：`taskkill` 啟動失敗時程序還活著，這裡卻刪了 pid 檔，之後 ASN 找不到它、重開也收不掉。
        // 建立時間還對得上＝還是同一個 mux 活著：留著 pid 檔（下次還找得到、可以重試），回錯
        for _ in 0..GONE_RETRIES {
            // 程序已結束但 ASN 還握著 handle 時建立時間照樣查得到（#1818），所以也要看它還活不活（#1867），
            // 不然收成功了卻回「沒有結束」、pid 檔留著，之後開窗被它擋住
            if self.runner.started_ms(pid) != at || !self.runner.alive(pid) {
                let _ = std::fs::remove_file(&self.paths.pid);
                self.clear_heartbeat();
                return Ok(());
            }
            self.runner.sleep(POLL);
        }
        // 沒停成：這個 mux 還活著，之後它真的掛了要照常接回，所以清掉剛寫的「我們自己收的」記號
        let _ = std::fs::remove_file(self.paths.dir.join(STOPPED_FILE));
        Err(format!("終端服務（程序 {pid}）沒有結束，保留記錄，之後可以再試"))
    }
}

#[cfg(test)]
mod env_removal_tests;

#[cfg(test)]
mod tests;
#[cfg(test)]
#[path = "mux/not_up_tests.rs"]
mod not_up_tests;
#[cfg(all(test, unix))]
#[path = "mux/dir_tests.rs"]
mod dir_tests;

mod job;
mod lock;
mod env;
#[allow(unused_imports)]
pub use self::env::{clean_old, pane_collisions, registry_conflicts, secret_notice, user_env_names, wrapper_removals};
#[allow(unused_imports)]
use self::job::{JOB_BREAKAWAY_OK, JOB_KILL_ON_CLOSE, JOB_SILENT_BREAKAWAY_OK, is_server_image, is_server_image_text, same_path};
#[allow(unused_imports)]
#[cfg(unix)]
use self::job::{is_server_image_unix};
#[allow(unused_imports)]
pub use self::job::{JobRisk, job_line, job_risk, mux_after_job, note, recorded_at, stopped_mark};
#[allow(unused_imports)]
#[cfg(not(windows))]
pub use self::job::{own_job};
#[allow(unused_imports)]
#[cfg(windows)]
pub use self::job::{own_job};
#[allow(unused_imports)]
use self::lock::{StartLock, lock_stale};

use super::config;
