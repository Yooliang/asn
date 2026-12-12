//! 子程序執行（Runner）與檔案存取（Fs）的介面、真實的檔案存取，與窗格探測的結果型別。
use super::*;
use crate::env_table::EnvVars;

/// 讀窗格畫面判斷程式結束了沒的結果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaneProbe {
    /// 看到帶暗號的結束標記（結束碼）
    Exited(i32),
    /// 讀到畫面，沒有結束標記：確認還活著
    Alive,
    /// 沒讀到畫面（失敗、被暫停略過）或沒有暗號：不知道
    Unknown,
}

/// 外部程式的執行結果
#[derive(Debug, Clone, Default)]
pub struct RunOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
    /// 結束碼（被訊號結束或假的執行器沒給＝None）；只給 log 用
    pub code: Option<i32>,
}

/// 執行外部程式的介面
pub trait Runner {
    /// 執行並等待；逾時要結束子行程並回錯誤
    fn run(&self, program: &Path, args: &[String], env: &EnvVars, timeout: Duration) -> Result<RunOutput, String>;
    /// 同 run，但子行程只拿到 env 裡的變數（先清空環境再放白名單；B2b 的 mux cli spawn 用，設計 11.2-5）。
    /// 預設＝run（測試的假 runner 照樣記下 env）
    fn run_clean(&self, program: &Path, args: &[String], env: &EnvVars, timeout: Duration) -> Result<RunOutput, String> {
        self.run(program, args, env, timeout)
    }
    /// 啟動後不等待，回傳行程編號
    fn spawn(&self, program: &Path, args: &[String], env: &EnvVars) -> Result<u32, String>;
    /// 同 spawn，但子行程只拿到 env 裡的變數（不繼承 ASN 自己的環境；#475 經 pi 開在自帶終端用）。
    /// 預設＝spawn（測試的假 runner 照樣記下 env）
    fn spawn_clean(&self, program: &Path, args: &[String], env: &EnvVars) -> Result<u32, String> {
        self.spawn(program, args, env)
    }
    /// 同 spawn_clean，再加上脫離：新程序群組、盡量脫離 ASN 所在的 Job Object，ASN 結束時不會被帶走（B2 的 mux 用）。
    /// 預設＝spawn_clean（測試的假 runner 照樣記下 env）
    fn spawn_detached(&self, program: &Path, args: &[String], env: &EnvVars) -> Result<u32, String> {
        self.spawn_clean(program, args, env)
    }
    /// 結束一個自己剛啟動的行程與它的子行程樹（等 socket 逾時要清掉剛開的視窗，不留桌面孤兒）
    fn kill_tree(&self, pid: u32);
    fn hide_window(&self, pid: u32, hide: fn(u32)) {
        hide(pid)
    }
    /// 這個程序底下所有還活著的子孫（沿著父程序編號往下找；中間那層已經退出也找得到，因為父編號是登記在子程序上的）。
    /// 建立時間比 pid 早的要由呼叫端自己濾掉（編號可能被重用）。預設沒有（測試的假 runner 不用改）
    fn descendants_of(&self, _pid: u32) -> Vec<u32> {
        Vec::new()
    }
    /// 結束程序樹之前先確認程序表可信（見 [`table_check`]）。預設**不可信**：沒有明確實作的 runner 不能被拿來結束程序樹
    fn check_process_table(&self, _mux: u32) -> Result<(), String> {
        Err("沒有實作程序表檢查".into())
    }
    /// ASN 自己和它的祖先（沿著父程序編號往上，含自己）。結束一棵程序樹之前，確認這些都不在樹裡。預設只有自己
    fn self_ancestors(&self) -> Vec<u32> {
        vec![std::process::id()]
    }
    /// 行程的建立時間（毫秒，查不到＝None）：結束行程前用來確認還是當初啟動的那一個，防程式編號被回收後誤殺別人
    fn started_ms(&self, pid: u32) -> Option<u64>;
    /// 程序的執行檔完整路徑（查不到＝None）。結束不是剛起的程序前核對用。預設查不到
    fn exe_path(&self, _pid: u32) -> Option<PathBuf> {
        None
    }
    /// 這個程序還在不在。預設＝在（測試的假 runner 不用改）
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    /// 這個程序的父程序編號（程序表裡沒有這個程序、或讀不到＝None；父程序已經結束時編號仍記在子程序上）。
    /// 建立時間由呼叫端自己核對（編號可能被重用）。預設沒有（#2464：認領掃描判斷看畫面視窗是誰開的）
    fn parent_of(&self, _pid: u32) -> Option<u32> {
        None
    }
    /// 本機正在跑的 `wezterm-gui` 程序與命令列（#2309 重開 ASN 後認回看畫面的 GUI）。預設沒有
    fn gui_procs(&self) -> Vec<(u32, Vec<String>)> {
        Vec::new()
    }
    fn sleep(&self, d: Duration);
    /// 這個平台查得到「看畫面的 GUI 的視窗出現了沒」。查不到（Linux：X11／Wayland 沒有可靠的方法）就不等視窗，
    /// 活過最短時間就算開好了。預設＝查得到（測試的假 runner 照舊）
    fn can_see_windows(&self) -> bool {
        true
    }
    /// 這個程序（看畫面的 GUI）的視窗已經出現。預設＝false（測試、沒有畫面的建置）
    fn window_up(&self, _pid: u32) -> bool {
        false
    }
}

/// 檔案檢查介面
pub trait Fs {
    fn exists(&self, p: &Path) -> bool;
    /// 檔案大小（不是檔案或不存在＝None）。找 WezTerm 時大小為 0 的占位檔當找不到（build.rs 沒取過檔時放的空檔）。
    /// 預設：存在就當有內容（測試的假檔案系統不用改）
    fn file_len(&self, p: &Path) -> Option<u64> {
        self.exists(p).then_some(1)
    }
    /// 讀一個小文字檔（讀不到、太大＝None）。只用來看 WezTerm 自己的 log；預設讀不到（測試的假檔案系統不用改）
    fn read_text(&self, _p: &Path) -> Option<String> {
        None
    }
    /// 檔案的最後修改時間（Unix 毫秒；量不到＝None）
    fn modified_ms(&self, _p: &Path) -> Option<u64> {
        None
    }
    /// 刪一個檔（只用在清自己剛啟動、已退出的 GUI 留下的通訊檔）；預設不做事
    fn remove_file(&self, _p: &Path) {}
    /// 解開連結、`..` 之後的真實路徑（不存在＝None）。預設：存在就照原樣（假檔案系統沒有連結）
    fn real_path(&self, p: &Path) -> Option<PathBuf> {
        self.exists(p).then(|| p.to_path_buf())
    }
}

pub struct RealFs;

impl Fs for RealFs {
    fn exists(&self, p: &Path) -> bool {
        p.exists()
    }
    fn file_len(&self, p: &Path) -> Option<u64> {
        std::fs::metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len())
    }
    fn read_text(&self, p: &Path) -> Option<String> {
        let m = std::fs::metadata(p).ok().filter(|m| m.is_file())?;
        if m.len() > LOG_READ_MAX {
            return None;
        }
        std::fs::read(p).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
    }
    fn modified_ms(&self, p: &Path) -> Option<u64> {
        let t = std::fs::metadata(p).ok()?.modified().ok()?;
        t.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
    }
    fn remove_file(&self, p: &Path) {
        let _ = std::fs::remove_file(p);
    }
    fn real_path(&self, p: &Path) -> Option<PathBuf> {
        std::fs::canonicalize(p).ok()
    }
}
