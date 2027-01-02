//! Linux（含 ARM 無頭機）的 `Os`（#2863）：讓遠端關閉／喚醒在 Linux 真的能列程序、判活著、取命令列與建立時間、結束程序。
//!
//! 不另寫第二份 `/proc` 讀法，全部沿用現成的：
//! - 程序表、命令列：`launch/term_ident.rs` 的 `ProcOs`（這裡只多一道「只留自己 uid」）
//! - 建立時間：`mailroom/heartbeat.rs` 的 `process_started_ms`（`btime` 加 `starttime`，comm 從最後一個「)」切；只到秒）
//! - 還是不是同一個程序：`launch/proc_tree.rs` 的 `same_from`（不是殭屍、建立時間沒變；防 pid 重用）
//!
//! 語意照 Windows 版 `RealOs`：守門（保護名單、同意、後代範圍、不碰自己與祖先）在呼叫端 `partner_ops` 的 `guard`，這一層不放寬；
//! 只多幾道不論呼叫端怎麼寫都成立的底線：不結束 pid 0／1／自己、不結束別的使用者的程序。
use super::{Os, Proc, RealOs};
use crate::launch::proc_tree;
use crate::launch::term::term_ident::ProcOs;
use std::os::unix::fs::MetadataExt;
use std::time::{Duration, Instant};

/// 自己的 uid（`/proc/self` 屬於誰）。讀不到＝None，之後一律不列、不殺
fn my_uid() -> Option<u32> {
    std::fs::metadata("/proc/self").ok().map(|m| m.uid())
}

/// 這個程序屬於哪個 uid；程序不在＝None
fn owner_uid(pid: u32) -> Option<u32> {
    std::fs::metadata(format!("/proc/{pid}")).ok().map(|m| m.uid())
}

/// 只留 uid 是自己的程序（不讀別人的）。`uid_of` 可換，測試給假的
pub(super) fn own_processes(all: Vec<Proc>, me: Option<u32>, uid_of: &dyn Fn(u32) -> Option<u32>) -> Vec<Proc> {
    let Some(me) = me else { return Vec::new() };
    all.into_iter().filter(|p| uid_of(p.pid) == Some(me)).collect()
}

/// 還活著＝還在、而且不是已結束只等收屍的殭屍。`expected_start_ms` 有值時，建立時間也要對得上（編號被別的程序重用就是 false）
pub(super) fn alive_as(pid: u32, expected_start_ms: Option<u64>) -> bool {
    let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { return false };
    match expected_start_ms {
        None => proc_tree::running_in(&stat),
        Some(ms) => match std::fs::read_to_string("/proc/stat") {
            Ok(proc_stat) => proc_tree::same_from(&stat, &proc_stat, ms / 1000),
            Err(_) => false,
        },
    }
}

fn send(pid: u32, sig: i32) -> Result<(), String> {
    // SAFETY：只送信號，不碰記憶體；pid 已在呼叫前核對過建立時間
    let r = unsafe { libc::kill(pid as libc::pid_t, sig) };
    if r == 0 {
        return Ok(());
    }
    let e = std::io::Error::last_os_error();
    // 剛好已經結束：目的達成
    if e.raw_os_error() == Some(libc::ESRCH) {
        Ok(())
    } else {
        Err(format!("送信號給程序 {pid} 失敗：{e}"))
    }
}

fn wait_gone(pid: u32, start_ms: u64, total: Duration) -> bool {
    let t0 = Instant::now();
    loop {
        if !alive_as(pid, Some(start_ms)) {
            return true;
        }
        if t0.elapsed() >= total {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// 先 SIGTERM，等 `grace`，還是同一個程序且活著才 SIGKILL（再等 1 秒確認）。送信號前一律再核對一次建立時間
pub(super) fn terminate_in(pid: u32, grace: Duration) -> Result<(), String> {
    if pid <= 1 || pid == std::process::id() {
        return Err(format!("這個程序不能結束（{pid}）"));
    }
    if my_uid().is_none() || owner_uid(pid) != my_uid() {
        return Err(format!("不是這個使用者的程序，不結束（{pid}）"));
    }
    let start = crate::heartbeat::process_started_ms(pid).ok_or_else(|| format!("開不了程序 {pid}"))?;
    send(pid, libc::SIGTERM)?;
    if wait_gone(pid, start, grace) {
        return Ok(());
    }
    if alive_as(pid, Some(start)) {
        send(pid, libc::SIGKILL)?;
    }
    if wait_gone(pid, start, Duration::from_secs(1)) {
        Ok(())
    } else {
        Err(format!("程序 {pid} 結束不了"))
    }
}

impl Os for RealOs {
    fn cmdline(&self, pid: u32) -> Option<String> {
        ProcOs::new().cmdline(pid)
    }
    fn stdin_on_terminal(&self, pid: u32) -> Option<bool> {
        crate::bridge::procscan::stdin_on_terminal(std::path::Path::new("/proc"), pid)
    }
    fn cwd(&self, pid: u32) -> Option<String> {
        std::fs::read_link(format!("/proc/{pid}/cwd")).ok().map(|p| p.to_string_lossy().into_owned())
    }
    fn codex_window(&self, talk: &str) -> Option<u32> {
        crate::launch::codex_open::desk::window_here(talk)
    }
    fn processes(&self) -> Vec<Proc> {
        own_processes(ProcOs::new().processes(), my_uid(), &owner_uid)
    }
    fn alive(&self, pid: u32) -> bool {
        alive_as(pid, None)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        crate::heartbeat::process_started_ms(pid)
    }
    fn memory_bytes(&self, pid: u32) -> Option<u64> {
        // 讀 /proc/<pid>/status 的 VmRSS（單位 kB）
        let text = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
        let kb: u64 = text.lines().find_map(|l| l.strip_prefix("VmRSS:"))?.split_whitespace().next()?.parse().ok()?;
        kb.checked_mul(1024)
    }
    fn close_window(&self, _pid: u32) -> bool {
        // Linux 沒有主控台視窗可以送關閉訊息；關閉走 terminate 與共用終端
        false
    }
    fn mux_session_of(&self, pid: u32) -> Option<String> {
        // 照程序認它在哪一個窗格（#2479），與 Windows 同一個出口
        crate::launch::term::mux_row_of_process(self, pid)
    }
    fn stop_mux_session(&self, id: &str) -> Result<(), String> {
        crate::launch::term::stop_mux_partner(id)
    }
    fn note_closing(&self, id: &str, on: bool) {
        crate::launch::term::note_closing(id, on)
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        terminate_in(pid, proc_tree::GRACE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nowin::NoWindow;
    use std::os::unix::process::ExitStatusExt;
    use std::process::{Child, Command, Stdio};

    /// 測試起的子程序：離開時一定收掉，不留殭屍與孤兒
    struct Kid(Child);
    impl Drop for Kid {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    fn spawn(args: &[&str]) -> Kid {
        let mut c = Command::new(args[0]);
        c.no_window().args(&args[1..]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        Kid(c.spawn().expect("起子程序"))
    }
    fn now_ms() -> u64 {
        crate::heartbeat::now_ms()
    }

    #[test]
    fn _2863_列得到真子程序_命令列與建立時間都對() {
        let before = now_ms();
        let kid = spawn(&["sleep", "60"]);
        let after = now_ms();
        let pid = kid.0.id();
        let os = RealOs;
        let table = os.processes();
        let p = table.iter().find(|p| p.pid == pid).expect("程序表要列得到剛起的 sleep");
        assert_eq!(p.name, "sleep");
        assert_eq!(p.ppid, std::process::id());
        let cmd = os.cmdline(pid).expect("讀得到命令列");
        assert!(cmd.contains("sleep") && cmd.contains("60"), "{cmd}");
        let started = os.started_ms(pid).expect("讀得到建立時間");
        // /proc 的時間只到秒，btime 也有進位誤差：容許前後數秒
        assert!(started + 3000 >= before && started <= after + 3000, "建立時間 {started} 要落在 {before}～{after} 附近");
        assert!(os.cwd(pid).is_some());
        assert!(os.memory_bytes(pid).is_some());
    }

    #[test]
    fn _2863_活著為真_收屍後為假_編號被重用不算同一個() {
        let mut kid = spawn(&["sleep", "60"]);
        let pid = kid.0.id();
        let os = RealOs;
        assert!(os.alive(pid));
        let start = os.started_ms(pid).unwrap();
        assert!(alive_as(pid, Some(start)), "同編號同建立時間＝同一個");
        assert!(!alive_as(pid, Some(start + 10_000)), "同編號、建立時間不同＝被別的程序重用，不算活著");
        let _ = kid.0.kill();
        let _ = kid.0.wait();
        assert!(!os.alive(pid), "結束並收屍後不再活著");
        assert!(!alive_as(pid, Some(start)));
    }

    #[test]
    fn _2863_殭屍不算活著() {
        let mut kid = spawn(&["true"]);
        let pid = kid.0.id();
        // 等它結束但先不收屍：/proc 還在，狀態是 Z
        let t0 = Instant::now();
        while std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| proc_tree::running_in(&s)) && t0.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(std::path::Path::new(&format!("/proc/{pid}")).exists());
        assert!(!RealOs.alive(pid));
        let _ = kid.0.wait();
    }

    /// 清單裡「確定是別人的」那些。列出之後、查之前就結束的程序查不到擁有者，不算（#2977：全套測試同時跑，短命的子程序很多）
    fn others(table: &[Proc], me: u32) -> Vec<u32> {
        table.iter().filter(|p| owner_uid(p.pid).is_some_and(|u| u != me)).map(|p| p.pid).collect()
    }

    fn pid1_is_mine(me: u32) -> bool {
        me == 0 || owner_uid(1) == Some(me)
    }

    #[test]
    fn _2977_查的時候已經結束的程序不算別人的() {
        let me = my_uid().unwrap();
        let mut kid = std::process::Command::new("true").no_window().spawn().unwrap();
        let gone = kid.id();
        kid.wait().unwrap();
        let mk = |pid| Proc { pid, ppid: 1, name: "x".into() };
        assert_eq!(others(&[mk(gone), mk(std::process::id())], me), Vec::<u32>::new());
        if !pid1_is_mine(me) {
            assert_eq!(others(&[mk(1)], me), vec![1]);
        }
    }

    #[test]
    fn _2863_只列自己的程序() {
        let Some(me) = my_uid() else { panic!("讀不到自己的 uid") };
        if me == 0 {
            eprintln!("略過：測試環境是 root，看得到的程序都算自己的，無法驗證「不列別人的」");
            return;
        }
        let table = RealOs.processes();
        assert!(!table.is_empty());
        assert_eq!(others(&table, me), Vec::<u32>::new(), "只能有自己的程序");
        if !pid1_is_mine(me) {
            assert!(table.iter().all(|p| p.pid != 1), "pid 1 是別人的，不列");
        }
        assert!(table.iter().any(|p| p.pid == std::process::id()), "自己要在裡面");
    }

    #[test]
    fn _2863_uid_篩選純函式() {
        let mk = |pid| Proc { pid, ppid: 1, name: "x".into() };
        let uid_of = |pid: u32| Some(if pid == 5 { 7 } else { 1000 });
        let got = own_processes(vec![mk(5), mk(6)], Some(1000), &uid_of);
        assert_eq!(got.iter().map(|p| p.pid).collect::<Vec<_>>(), vec![6]);
        assert!(own_processes(vec![mk(6)], None, &uid_of).is_empty(), "讀不到自己的 uid 就一個都不列");
    }

    /// 真實 `/proc/<pid>/stat` 與 `/proc/stat` 的樣本（取自這台 aarch64 機器，只把程序名換成含空白與括號的）
    const STAT_WEIRD: &str = "1713150 (my (weird) name) R 1713149 1713150 1713149 0 -1 4194304 93 0 0 0 0 0 0 0 20 0 1 0 14190256 19951616 369 18446744073709551615 210932409303040 210932409328276 281474551185776 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0 210932409432672 210932409434312 210932825206784 281474551188111 281474551188131 281474551188131 281474551189483 0";
    const PROC_STAT: &str = "cpu  1 2 3 4\nintr 0\nbtime 1796503328\nprocesses 99\n";

    #[test]
    fn _2863_stat_解析_程序名含空白與括號也對() {
        // 起始 14190256 刻度 / 100 = 141902 秒，加開機時間
        let start = 1796503328 + 141902;
        assert_eq!(crate::heartbeat::parse_start_secs(STAT_WEIRD, PROC_STAT), Some(start));
        assert!(proc_tree::same_from(STAT_WEIRD, PROC_STAT, start));
        assert!(!proc_tree::same_from(STAT_WEIRD, PROC_STAT, start + 1), "同編號、建立時間不同＝被重用的別人");
        assert!(proc_tree::running_in(STAT_WEIRD));
        let zombie = STAT_WEIRD.replace(") R ", ") Z ");
        assert!(!proc_tree::running_in(&zombie) && !proc_tree::same_from(&zombie, PROC_STAT, start), "殭屍不算");
        assert!(!proc_tree::running_in("壞掉的內容"));
    }

    #[test]
    fn _2863_結束一個尊重_term_的程序() {
        let mut kid = spawn(&["sleep", "60"]);
        let pid = kid.0.id();
        let t0 = Instant::now();
        RealOs.terminate(pid).expect("結束得了");
        assert!(t0.elapsed() < Duration::from_secs(2), "尊重 TERM 的不用等到寬限");
        assert_eq!(kid.0.wait().unwrap().signal(), Some(libc::SIGTERM));
    }

    #[test]
    fn _2863_不理_term_的程序_寬限後被_kill() {
        // 迴圈裡只睡 1 秒：殺掉殼之後留下的孤兒很快自己結束，不留 60 秒的殘渣
        let mut kid = spawn(&["sh", "-c", "trap '' TERM; while :; do sleep 1; done"]);
        let pid = kid.0.id();
        std::thread::sleep(Duration::from_millis(400)); // 等 trap 設好
        let t0 = Instant::now();
        terminate_in(pid, Duration::from_secs(1)).expect("寬限後要補 KILL");
        assert!(t0.elapsed() >= Duration::from_secs(1), "要先給寬限才補 KILL：{:?}", t0.elapsed());
        assert_eq!(kid.0.wait().unwrap().signal(), Some(libc::SIGKILL));
    }

    #[test]
    fn _2863_不結束不該結束的() {
        assert!(RealOs.terminate(0).is_err());
        assert!(RealOs.terminate(1).is_err());
        assert!(RealOs.terminate(std::process::id()).is_err(), "不結束自己");
        assert!(RealOs.terminate(u32::MAX - 1).is_err(), "不存在的程序要講白話的錯");
    }

    /// 只看「有沒有出錯」抓不到：不是 root 時就算拿掉擁有者核對，系統本來就會拒絕送信號。所以比對我們自己的那句話。
    /// 1 號、2 號跳過（1 會先被「不結束系統程序」擋掉，測不到擁有者核對）
    #[test]
    fn _2863_不結束別的使用者的程序() {
        let me = my_uid().expect("讀不到自己的 uid");
        if me == 0 {
            // root 下一旦核對壞掉，這支會真的結束別人的程序，所以不跑
            eprintln!("以 root 執行，略過");
            return;
        }
        let other = std::fs::read_dir("/proc").unwrap().filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
            .find(|p| *p > 2 && owner_uid(*p).is_some_and(|u| u != me));
        let Some(pid) = other else {
            eprintln!("這個環境沒有別的使用者的程序可試，略過");
            return;
        };
        let err = terminate_in(pid, Duration::from_millis(10)).expect_err("別人的程序不能結束");
        assert!(err.contains("不是這個使用者"), "{err}");
    }

    /// 接線：PartnerOps 的正式環境（`SystemOpsEnv`）給的 `Os` 就是這一份，不是回空表的舊版；
    /// 守門 `guard` 用的 `kill_set_with` 吃它的程序表，要找得到自己起的子程序
    #[test]
    fn _2863_正式環境的_os_是真的_守門找得到後代() {
        use crate::bridge::partner_ops::{OpsEnv, SystemOpsEnv};
        let relay = std::sync::Arc::new(crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
        let env = SystemOpsEnv { data_dir: std::env::temp_dir(), relay, local_mail: Default::default() };
        let os = env.os();
        let kid = spawn(&["sleep", "60"]);
        let pid = kid.0.id();
        let table = os.processes();
        assert!(!table.is_empty(), "正式環境的程序表不能是空的");
        let allowed = super::super::kill_set_with(&table, pid, None, os.own_pid(), &|p| os.started_ms(p));
        assert_eq!(allowed, vec![pid], "自己起的 sleep 要在可結束清單裡（不然 close 在 Linux 會被擋）");
        assert!(os.alive(pid));
    }
}
