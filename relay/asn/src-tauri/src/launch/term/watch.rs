//! 背景執行緒：背景夥伴數快取、認領監看、畫面監看、組出真實的終端服務。
use super::*;

#[cfg(feature = "gui")]
pub type LiveTerms = TermService<wezterm::RealRunner, wezterm::RealFs>;

/// `background_partners` 的特殊值：沒有服務或沒有夥伴／服務在跑但數不出人數
pub const BG_NONE: i64 = 0;

pub const BG_UNKNOWN: i64 = -1;

/// 啟動後背景查到的結果（Status 只讀這個，不在每次狀態查詢時開 wezterm 程序）。沒查過＝BG_NONE
pub(super) static BACKGROUND_PARTNERS: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(BG_NONE);

pub fn background_partners_cached() -> i64 {
    BACKGROUND_PARTNERS.load(std::sync::atomic::Ordering::SeqCst)
}

#[cfg(test)]
pub fn set_background_partners_for_test(n: i64) {
    BACKGROUND_PARTNERS.store(n, std::sync::atomic::Ordering::SeqCst);
}

/// 背景夥伴人數的查詢間隔：WezTerm 20240203 回 list 時走程序樹會當掉（upstream #7705），盡量少問
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(super) const BACKGROUND_PARTNER_POLL_SECS: u64 = 300;

/// ASN 這次不用共用終端服務時，背景查一次（之後每 5 分鐘再查，使用者自己關掉夥伴時人數會減少）。沒在用就不查、不開執行緒。
/// 只讀（`wezterm cli list`），不起 mux、不動夥伴；截圖模式不做
#[cfg(feature = "gui")]
pub fn start_background_partner_watch(terms: std::sync::Arc<LiveTerms>) {
    if std::env::args().any(|a| a == "--shot") || terms.use_mux {
        return;
    }
    let spawned = std::thread::Builder::new().name("asn-bg-partners".into()).spawn(move || loop {
        let n = terms.background_partners();
        let before = BACKGROUND_PARTNERS.swap(n, std::sync::atomic::Ordering::SeqCst);
        if before != n {
            elog!("共用終端服務裡有 {} 位夥伴在背景跑（這次 ASN 沒有在管它們）", if n == BG_UNKNOWN { "數不出幾".to_string() } else { n.to_string() });
        }
        if n == BG_NONE {
            return; // 沒有服務或沒有夥伴：這次 ASN 不會再開新的，不用再查
        }
        std::thread::sleep(std::time::Duration::from_secs(BACKGROUND_PARTNER_POLL_SECS));
    });
    if let Err(e) = spawned {
        elog!("背景夥伴人數的查詢開不了（不影響啟動）：{e}");
    }
}

/// 認回重開前就開著的看畫面 GUI（#2309）的重試次數與間隔：夥伴名單接回要一小段時間，名單空的時候先等
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(super) const ADOPT_VIEWER_TRIES: u32 = 24;

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub(super) const ADOPT_VIEWER_EVERY_SECS: u64 = 5;

/// 啟動後在背景掃一次還開著的看畫面 GUI 並登記回去，不擋啟動；名單接回來（有夥伴）之後掃一次就結束
#[cfg(feature = "gui")]
pub fn start_viewer_adopt(terms: std::sync::Arc<LiveTerms>) {
    if std::env::args().any(|a| a == "--shot") || !terms.use_mux {
        return;
    }
    let spawned = std::thread::Builder::new().name("asn-adopt-viewers".into()).spawn(move || {
        for _ in 0..ADOPT_VIEWER_TRIES {
            let (known, n) = terms.adopt_viewers();
            if known > 0 {
                if n > 0 {
                    elog!("重開後認回 {n} 個還開著的終端畫面");
                }
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(ADOPT_VIEWER_EVERY_SECS));
        }
        // 名單空著是因為終端列暫時接不回：不放棄，等重試接回（start_reclaim_retry）後會再掃一次
        let waiting = terms.waiting_count();
        if waiting > 0 {
            view_log(&format!("mux-view adopt 暫時等不到夥伴名單（{waiting} 列還在等終端服務），夥伴接回後會再認一次"));
        } else {
            view_log("mux-view adopt 等不到夥伴名單，這次不認回");
        }
    });
    if let Err(e) = spawned {
        elog!("認回終端畫面的執行緒開不了（不影響啟動）：{e}");
    }
}

/// 空記憶體（位元組）；讀不到回 None
#[cfg(all(feature = "gui", windows))]
pub(crate) fn free_memory_bytes() -> Option<u64> {
    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut m: MemoryStatusEx = unsafe { std::mem::zeroed() };
    m.length = std::mem::size_of::<MemoryStatusEx>() as u32;
    (unsafe { GlobalMemoryStatusEx(&mut m) } != 0).then_some(m.avail_phys)
}

#[cfg(all(feature = "gui", not(windows)))]
pub(crate) fn free_memory_bytes() -> Option<u64> {
    None
}

/// 外掛狀態檔的 state（只拿來決定讀的頻率，讀不到就是 None）
#[cfg(feature = "gui")]
pub(super) fn mod_state_of(status_dir: &Path, sid: &str) -> Option<String> {
    let text = std::fs::read_to_string(status_dir.join(format!("{sid}.json"))).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("state").and_then(|s| s.as_str()).map(String::from)
}

/// 寫判斷結果（只有 session、固定代號與時間）；沒有提示就刪掉，名單馬上回到原本的說明
#[cfg(feature = "gui")]
pub(super) fn write_screen_code(dir: &Path, sid: &str, code: Option<&str>, now: u64) {
    let path = dir.join(format!("{sid}.json"));
    let Some(code) = code else {
        let _ = std::fs::remove_file(&path);
        return;
    };
    let _ = std::fs::create_dir_all(dir);
    let body = serde_json::json!({ "sessionId": sid, "code": code, "at": now }).to_string();
    // 畫面判斷結果，幾秒就重算：純狀態
    let _ = crate::settings::atomic::write(&path, body.as_bytes(), crate::settings::atomic::STATE);
}

/// 背景讀 Claude 夥伴視窗的畫面，判斷卡在哪（todo-next-162）。Windows 預設開；只標狀態與提醒本人，沒有按鈕，也不送字
#[cfg(feature = "gui")]
pub fn start_screen_watch(terms: std::sync::Arc<LiveTerms>, work_dir: &Path) {
    use super::super::screen_watch::{match_sessions, pace_of, Schedule, ENV_SCREEN_WATCH, TICK_MS};
    if !super::super::screen_watch::enabled(crate::flags::switch_raw(ENV_SCREEN_WATCH).as_deref()) || std::env::args().any(|a| a == "--shot") {
        return;
    }
    let sessions_dir = crate::identity::home_dir().join(".claude").join("sessions");
    let asn_dir = crate::identity::home_dir().join(".asn");
    let (status_dir, screen_dir) = (asn_dir.join("status"), asn_dir.join(crate::bridge::roster::SCREEN_DIR));
    // 統計行寫進機器資料夾的 ui.log，和前端的紀錄同一份（ui_log::append 的另一個呼叫端也是 work_dir）
    let log_dir = work_dir.to_path_buf();
    let spawned = std::thread::Builder::new().name("asn-screen-watch".into()).spawn(move || {
        let mut schedule = Schedule::default();
        // 一行說明（退避很久、不再讀沒有紀錄檔的視窗）也寫進 ui.log；只有編號、次數、秒數，沒有畫面內容
        let note = |now: u64, line: &str| {
            let _ = crate::ui_log::append(&log_dir, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(now as i64))]);
        };
        // 編號 → 目前的提醒
        let mut notices: std::collections::BTreeMap<String, PartnerNotice> = Default::default();
        // 已經寫過「認不得的選單」的視窗：同一段停留只寫一次（#1799）
        let mut attention_logged: std::collections::BTreeSet<String> = Default::default();
        // 保底通知：每扇視窗「這段畫面從何時起沒變」
        // 已通知的紀錄存檔：重啟 ASN 後 30 分鐘內同一段不重寄（#2264 一審 4）
        let mut stuck = super::super::stuck_prompt::StuckWatch::load(&log_dir.join(super::super::stuck_prompt::STATE_FILE), crate::heartbeat::now_ms());
        loop {
            std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
            // 設定頁關掉：不讀畫面，已顯示的提醒也收掉；名單上的固定字過期（2 分鐘）就不再顯示。打開就接著讀
            if super::super::screen_watch::user_off() {
                notices.clear();
                if let Ok(mut g) = PARTNER_NOTICES.lock() {
                    g.clear();
                }
                continue;
            }
            let now = crate::heartbeat::now_ms();
            // 活著的 session（程序還在、建立時間相符）。還沒有檔案的視窗這一輪不讀，名單也沒有那一列可標
            let live = crate::bridge::roster::read_sessions_with(&sessions_dir, crate::heartbeat::session_alive, 0, "").unwrap_or_default();
            // 終端標題記 ASN 用的名字（H2）：session 的視窗名也要換成同一個，才比得上（H4a）
            let sessions: Vec<(String, String)> = with_names(|names| super::super::screen_watch::sessions_by_asn(live, names));
            let all = terms.watched_partners();
            let matched: Vec<(String, String)> = match_sessions(&all, &sessions).into_iter().filter(|(_, sid)| crate::bridge::roster::valid_sid(sid)).collect();
            let ids: Vec<&str> = all.iter().map(|(id, _)| id.as_str()).collect();
            let mut windows: Vec<(String, super::super::screen_watch::Pace)> = Vec::new();
            for (id, _) in &all {
                match matched.iter().find(|(w, _)| w == id) {
                    Some((_, sid)) => windows.push((id.clone(), pace_of(mod_state_of(&status_dir, sid).as_deref()))),
                    // 還沒有 session 檔：名單沒有這一列可標，只在剛開的一段時間內讀，結果只給本機畫面
                    None if schedule.early(id, now, &ids) => windows.push((id.clone(), pace_of(None))),
                    None => {
                        if let Some(line) = schedule.early_stopped(id, &ids) {
                            note(now, &line);
                        }
                    }
                }
            }
            notices.retain(|id, _| windows.iter().any(|(w, _)| w == id));
            let sid_of = |id: &str| matched.iter().find(|(w, _)| w == id).map(|(_, sid)| sid.as_str());
            let rows = terms.row_partners();
            let partner_of = |id: &str| rows.iter().find(|(row, _)| row == id).map(|(_, partner)| partner);
            stuck.retain_windows(&all.iter().filter(|(id, _)| windows.iter().any(|(w, _)| w == id)).filter_map(|(id, _)| super::super::stuck_prompt::key_for(partner_of(id), sid_of(id))).collect::<Vec<_>>());
            // 統計（#2460）：這一輪被每分鐘配額擋掉就記進 cli-gate 的統計行（只計數，不影響排程）
            let capped_before = schedule.capped_total();
            let due = schedule.due(now, &windows, free_memory_bytes());
            super::super::cli_gate::global().add_capped(schedule.capped_total().saturating_sub(capped_before));
            for id in due {
                let Some(pace) = windows.iter().find(|(w, _)| *w == id).map(|(_, p)| *p) else { continue };
                // 背景讀畫面是「例行」工作：終端服務剛逾時就略過這一次（不算讀失敗、不退避），使用者按的動作不受影響
                let view = super::super::cli_gate::source(super::super::cli_gate::Source::ScreenWatch, || super::super::cli_gate::routine(|| terms.partner_screen_view(&id)));
                if matches!(&view, Err(e) if super::super::cli_gate::is_skipped(e)) {
                    schedule.skipped(&id, now);
                    continue;
                }
                // 保底（#2256）：畫面停在「Do you want to proceed?」加編號選項超過 5 分鐘，認不認得成權限框都要通知。
                // 讀到畫面才比對；讀失敗不算框消失（不重置計時）
                if let (Some((_, name)), Ok(seen)) = (all.iter().find(|(w, _)| *w == id), view.as_ref()) {
                    let text = seen.as_ref().map(|(_, t)| t.as_str());
                    stuck.tick_session(name, partner_of(&id), sid_of(&id), text, now, &|line| note(now, line));
                }
                let result: Result<Option<&'static str>, String> = view.map(|v| v.and_then(|(code, _)| code));
                let code = result.as_ref().ok().copied().flatten();
                if let Some((_, sid)) = matched.iter().find(|(w, _)| *w == id) {
                    write_screen_code(&screen_dir, sid, code, now);
                }
                match (code, all.iter().find(|(w, _)| *w == id)) {
                    (Some(code), Some((_, name))) => match notice_for(name, code) {
                        Some(n) => {
                            notices.insert(id.clone(), PartnerNotice { partner_id: partner_of(&id).cloned(), ..n });
                            attention_logged.remove(&id);
                        }
                        None => {
                            notices.remove(&id);
                            if attention_logged.insert(id.clone()) {
                                note(now, &attention_log_line(name));
                            }
                        }
                    },
                    _ => {
                        notices.remove(&id);
                        attention_logged.remove(&id);
                    }
                }
                if let Some(line) = schedule.done(&id, pace, result.is_ok(), now) {
                    note(now, &line);
                }
            }
            if let Ok(mut g) = PARTNER_NOTICES.lock() {
                *g = notices.values().cloned().collect();
            }
            // 兩扇以上同時讀不到畫面：多半是終端服務卡住（程序還在，只看程序的監看看不出來），請監看馬上重看一次（#1887）
            if schedule.take_wake(now) {
                super::super::mux_watch::request_recheck();
                note(now, "好幾扇視窗同時讀不到畫面，請終端服務監看馬上重看一次");
            }
            if let Some(line) = schedule.report(now, windows.len()) {
                note(now, &line);
            }
        }
    });
    if let Err(e) = spawned {
        elog!("讀畫面的背景工作開不了（不影響啟動）：{e}");
    }
}

/// 啟動時要不要在背景收空的終端服務（純函式）：認回時有當掉類的夥伴就不收（#2578 S0）
pub(super) fn collect_at_start(background: bool, mux: bool, shot: bool, crashed: bool) -> bool {
    background && mux && !shot && !crashed
}

#[cfg(feature = "gui")]
pub fn live(data_dir: &Path, work_dir: &Path) -> LiveTerms {
    // 監看共用紀錄要早於 live_with 裡的認回與收空服務載入（#2578 P1a-2）；測試與截圖模式只留在記憶體
    let ledger = if cfg!(test) || std::env::args().any(|a| a == "--shot") {
        super::super::watch_ledger::WatchLedger::memory()
    } else {
        super::super::watch_ledger::WatchLedger::load(work_dir, super::super::auto_resume::boot_ms(crate::heartbeat::now_ms()))
    };
    // 正式啟動：mux 用本機真的位置（default_base）；背景工作（取 WezTerm、收空 mux）照常開。
    // 測試編譯時 default_base 會回暫存資料夾、背景工作一律不開（見 live_with）
    live_with(data_dir, super::super::mux::default_base(), !cfg!(test), std::sync::Arc::new(ledger))
}

/// 測試專用：mux 資料夾固定用新的暫存位置、不開任何背景工作。測試一律走這個，不直接呼叫 `live`（有原始碼守衛測試把關）
#[cfg(all(test, feature = "gui"))]
pub fn live_for_test(data_dir: &Path) -> LiveTerms {
    live_with(data_dir, Some(crate::test_guard::mux_base()), false, std::sync::Arc::new(super::super::watch_ledger::WatchLedger::memory()))
}

/// `live` 的本體：mux 的上層資料夾與「是否開背景工作」都由呼叫的人給。
/// `background`＝false 時不開：背景取 WezTerm（wezterm_fetch）與啟動時收空 mux（asn-mux-collect，會對真的 mux 下 stop）
#[cfg(feature = "gui")]
pub(super) fn live_with(data_dir: &Path, mux_base: Option<PathBuf>, background: bool, ledger: std::sync::Arc<super::super::watch_ledger::WatchLedger>) -> LiveTerms {
    let mut svc = TermService::from_env(data_dir.join("wezterm-term.lua"), data_dir.join("wezterm-terms.json"), crate::identity::home_dir(), wezterm::RealRunner, wezterm::RealFs);
    svc.set_watch_ledger(ledger);
    svc.mux_base = mux_base;
    svc.set_agy_args(Box::new(crate::gemini_session::live_args));
    // B2b 開關：Windows 預設開在共用的 mux 裡（0.2.4），ASN_TERM_MUX=0 才關。啟動時讀一次（要在 reclaim 之前，認領 mux 的列要看它）
    // #611：mux 建立在 WezTerm 開窗之上——ASN_TERM_WEZTERM 關著時 mux 無效（關係定義在 win_term::switches_from）
    let (env_wez, env_mux) = (crate::flags::switch_raw(super::super::win_term::ENV_WEZTERM), crate::flags::switch_raw(super::super::win_term::ENV_MUX));
    // Linux 等其他平台：預設關，本人在設定頁打開、而且 PATH 上找得到 wezterm 才開（0.2.9）
    let (wez, mux) = if cfg!(windows) {
        super::super::win_term::switches_from(env_wez.as_deref(), env_mux.as_deref())
    } else {
        let user_on = crate::bridge::read_settings(data_dir).term_server_on;
        let found = wezterm::locate(&wezterm::RealFs).is_ok();
        // 開了卻找不到 wezterm：背景去官方 GitHub 取固定版本（見 wezterm_fetch）；取好後重開 ASN 才會用上
        if background && super::super::wezterm_fetch::should_fetch(user_on, env_wez.as_deref(), env_mux.as_deref(), found) {
            super::super::wezterm_fetch::spawn_background(false);
        }
        super::super::win_term::unix_switches(env_wez.as_deref(), env_mux.as_deref(), user_on, found)
    };
    // #868：設定頁的「伺服器終端」開關。環境變數 0 優先；使用者關掉了就不用。啟動時讀一次，執行中不變（改了要重開 ASN 才生效，已開著的夥伴不會被搬）
    let (wanted, locked) = super::super::win_term::term_server_wanted(crate::flags::switch_raw(super::super::win_term::ENV_MUX).as_deref(), crate::bridge::read_settings(data_dir).term_server_off);
    let mux = mux && wanted;
    // 畫面只寫「已由系統設定固定」；細節（是哪個環境變數）放這裡，給想查的人看（#868）
    if locked {
        elog!("夥伴共用終端服務：環境變數 {}=0 固定關閉，設定頁的開關不會生效", super::super::win_term::ENV_MUX);
    }
    super::super::win_term::set_wezterm_windows(wez);
    svc.set_hold_config(wez);
    let (inside, limit) = super::super::mux::own_job();
    let earlier_mux = mux && svc.dir().ok().is_some_and(|d| svc.mux_handle(&d, BTreeMap::new()).is_ok_and(|m| m.live_pid().is_some()));
    let (mux, why_not) = super::super::mux::mux_after_job(mux, inside, limit, earlier_mux);
    if let Some(why) = why_not {
        elog!("終端服務：{why}");
        if let Some(Ok(paths)) = svc.mux_base.as_ref().map(|b| super::super::mux::paths(b)) {
            super::super::mux::note(&paths.dir, &why);
        }
        let _ = MUX_OFF_REASON.set(why);
    }
    svc.set_use_mux(mux);
    super::super::win_term::set_term_server_state(mux, locked);   // 設定頁用：這次實際有沒有在用、是不是被系統設定固定關
    if let Err(e) = svc.reclaim() {
        elog!("終端對照表接手失敗（不中斷啟動）：{e}");
    }
    // 工作群組的旗標寫進紀錄（第 4 步的前提：遇到會帶走 mux 的就不用 mux，見設計 11.2）。截圖模式不動
    if !std::env::args().any(|a| a == "--shot") {
        if let Some(Ok(paths)) = svc.mux_base.as_ref().map(|b| super::super::mux::paths(b)) {
            let (inside, limit) = super::super::mux::own_job();
            super::super::mux::note(&paths.dir, &super::super::mux::job_line(inside, limit));
        }
    }
    // ASN 當掉後可能留下空的 mux：背景查一次就好，不拖慢啟動、不重試、不會起新的（cli 全帶 --no-auto-start）。截圖模式不動。
    // 上面認回時有當掉的夥伴就不收（要在開背景執行緒前看，監看拿走之後就看不到了；#2578 S0）
    if collect_at_start(background, mux, std::env::args().any(|a| a == "--shot"), svc.has_crashed()) {
        if let (Ok(dir), Some(Ok(paths))) = (svc.dir(), svc.mux_base.as_ref().map(|b| super::super::mux::paths(b))) {
            let base_env: BTreeMap<String, String> = super::super::config::child_env().into_iter().collect();
            let spawned = std::thread::Builder::new().name("asn-mux-collect".into()).spawn(move || {
                let runner = wezterm::RealRunner;
                let m = super::super::mux::Mux { runner: &runner, cli: dir.cli.clone(), server: dir.cli.with_file_name(super::super::mux::MUX_EXE), paths, base_env };
                m.stop_if_empty("ASN 啟動時沒有夥伴");
            });
            if let Err(e) = spawned {
                elog!("終端服務：開不了背景檢查（不影響啟動）：{e}");
            }
        }
    }
    svc
}
