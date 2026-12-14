//! 測試用的真程序樹（只給 Linux 的 group 回歸測試用）：用 sh 開多層子孫，把每一層的 pid 寫進檔案。
//! 收尾只結束這裡記下的 pid，而且先核對啟動時間（編號被別的程序重用就不送）。
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// `$1`＝放 pid 檔的資料夾。開出的程序：
/// - `child` → `grand` → `great`：三層，都在同一個群組
/// - `stubborn`：不理 SIGTERM 的孫輩（只有 SIGKILL 收得掉）
/// - `lost`：父程序先結束、被改掛的程序（依父 pid 找不到它）
/// - `detached`：自己另開 session 的孫輩（夥伴視窗、終端服務、tmux 都是這種，不可以收）
///
/// 最後一行由 `$2` 決定根怎麼活：`eof`＝讀到 stdin 結束就自己離開，其他＝一直睡
const SCRIPT: &str = r#"d="$1"
sh -c 'sh -c "sleep 60 & echo \$! > \"$1/great\"; wait" x "$1" & echo $! > "$1/grand"; wait' x "$d" </dev/null >/dev/null 2>&1 &
echo $! > "$d/child"
sh -c 'sh -c "trap \"\" TERM; exec sleep 60" & echo $! > "$1/stubborn"; wait' x "$d" </dev/null >/dev/null 2>&1 &
sh -c 'sleep 60 & echo $! > "$1/lost"' x "$d" </dev/null >/dev/null 2>&1 &
sh -c 'setsid sleep 60 & echo $! > "$1/detached"; wait' x "$d" </dev/null >/dev/null 2>&1 &
if [ "$2" = eof ]; then while read -r _; do :; done; else sleep 60; fi
"#;

/// 要跟著停掉的
const OWNED: [&str; 5] = ["child", "grand", "great", "stubborn", "lost"];

pub(crate) struct Tree {
    dir: tempfile::TempDir,
    pids: Vec<(&'static str, u32, Option<u64>)>,
}

impl Tree {
    pub(crate) fn new() -> Tree {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tree.sh"), SCRIPT).unwrap();
        Tree { dir, pids: vec![] }
    }
    pub(crate) fn script(&self) -> PathBuf {
        self.dir.path().join("tree.sh")
    }
    pub(crate) fn dir(&self) -> &Path {
        self.dir.path()
    }
    /// 等每一層都寫好 pid 而且活著
    pub(crate) async fn ready(&mut self) {
        let deadline = Instant::now() + Duration::from_secs(30);
        for name in OWNED.into_iter().chain(["detached"]) {
            loop {
                let pid = std::fs::read_to_string(self.dir.path().join(name)).ok().and_then(|t| t.trim().parse::<u32>().ok());
                if let Some(p) = pid.filter(|p| running(*p)) {
                    self.pids.push((name, p, crate::heartbeat::process_started_ms(p)));
                    break;
                }
                assert!(Instant::now() < deadline, "假程序樹的 {name} 沒有在 30 秒內起來");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
        // 不理 TERM 的那一支要等它真的設好、換成 sleep
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    fn alive_of(&self, names: &[&str]) -> Vec<&'static str> {
        self.pids.iter().filter(|(n, p, s)| names.contains(n) && running(*p) && crate::heartbeat::process_started_ms(*p) == *s).map(|x| x.0).collect()
    }
    /// 同一個群組的子孫全部結束、另開 session 的還活著
    pub(crate) async fn assert_stopped(&self) {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !self.alive_of(&OWNED).is_empty() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let left = self.alive_of(&OWNED);
        assert!(left.is_empty(), "停止後還活著的子孫：{left:?}");
        assert_eq!(self.alive_of(&["detached"]), vec!["detached"], "另開 session 的程序不可以被收掉");
    }
    /// 不等：現在就不能有活著的
    pub(crate) fn assert_stopped_now(&self) {
        let left = self.alive_of(&OWNED);
        assert!(left.is_empty(), "還活著的子孫：{left:?}");
    }
    pub(crate) fn assert_all_alive(&self) {
        assert_eq!(self.alive_of(&OWNED).len(), OWNED.len(), "沒有要停就不能收子孫：{:?}", self.alive_of(&OWNED));
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        for (_, pid, started) in &self.pids {
            if *pid > 1 && running(*pid) && crate::heartbeat::process_started_ms(*pid) == *started {
                // SAFETY：只送信號；pid 是這棵測試樹自己開的，啟動時間也對得上
                unsafe { libc::kill(*pid as libc::pid_t, libc::SIGKILL) };
            }
        }
    }
}

/// 還在而且不是殭屍
pub(crate) fn running(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| crate::launch::proc_tree::running_in(&s))
}
