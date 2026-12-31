//! 終端服務監看的「一輪」與「接回結果通知」（#1818）。
//! 從 `mux_watch::start` 的迴圈抽出來：一輪做的事（寫狀態檔、算事故、寫紀錄、排通知、交給接回）集中在 [`run_round`]，
//! 對外的動作（開程序控制代碼、查事件記錄、寫紀錄、接回）經 [`Sink`]，測試換成假的，才能從「服務被砍」一路驗到「夥伴全部接回、通知排出」。
//! 另外放接回做完後的結果通知檔。
#![cfg(desktop)]

use super::mux::Disposal;
use super::mux_heartbeat::Hb;
use super::mux_watch::{crash_reason, empty_normal_exit, incident_line, keyless_incident_line, labels, queue_incident_notice, queue_notice, Incident, Member, Observed, ProcHandle, Tracker, Watch};
use super::watch_ledger::write_state;
use std::path::Path;

/// 卡死處置取消或失敗之後，這段時間內不再重判同一個終端服務（#1897 ④）
pub const STUCK_COOLDOWN_MS: u64 = 300_000;

/// 接回額度未到、卡死的終端服務這次不結束時，寫進紀錄的白話
pub const STUCK_HELD_TEXT: &str = "終端服務卡住了，10 分鐘內已經接回過一次，這次先不重啟；請稍後再看，或手動重開 ASN";

/// 卡死處置的記憶體狀態（不存檔）：上次取消的時間、已經通知過的終端服務
#[derive(Debug, Default)]
pub struct StuckGuard {
    cancelled: Option<((u32, u64), u64)>,
    notified: Option<(u32, u64)>,
    /// 已經寫過「沒有服務紀錄，先不處置」的 mux（每個 mux 只寫一次）
    unseen_logged: Option<(u32, u64)>,
}

impl StuckGuard {
    fn cooling(&self, mux: (u32, u64), now: u64) -> bool {
        self.cancelled.is_some_and(|(m, at)| m == mux && now.saturating_sub(at) < STUCK_COOLDOWN_MS)
    }
}

pub trait Sink {
    fn open(&self, pid: u32) -> Option<Box<dyn ProcHandle>>;
    fn event_text(&self, pid: Option<u32>) -> Option<String>;
    fn record(&self, line: &str);
    fn resume(&self, inc: &Incident);
    fn dispose_stuck(&self, _expected: (u32, u64), _seq: u64) -> Disposal {
        Disposal::Cancelled("這個環境不處理卡死".to_string())
    }
}

/// 一輪要用的路徑與時間
pub struct Round<'a> {
    pub state_file: &'a Path,
    pub work_dir: &'a Path,
    /// 這台 ASN 已經跑了幾秒（事故紀錄用）
    pub uptime_secs: u64,
}

/// 看一輪：記下確定結束的夥伴、算事故、存狀態檔；有事故就寫紀錄、排通知、交給接回。
/// `crashed`＝以當掉類結束碼結束的夥伴（誰, 結束碼），併進事故（#2578 S0）。
/// 回這一輪處理的事故（正常結束的空服務略過，回 None）。不處理卡死（心跳不參與判斷）；正式監看走 [`run_round_stuck`]
#[allow(clippy::too_many_arguments)]
pub fn run_round(w: &mut Watch, tracker: &mut Tracker, o: &Observed, exited: &[Member], crashed: &[(Member, i32)], now: u64, ctx: &Round, sink: &dyn Sink) -> Option<Incident> {
    round(w, tracker, o, exited, crashed, now, ctx, sink, true)
}

/// 同 [`run_round`]，再加上卡死處置（#1897 ④）。心跳只能把「活著」降級成「卡死」：
/// 程序已死（`live` 是 None）、沒有心跳、心跳還在動，都走舊判斷。
/// 心跳停了而且程序還在：先處置（在 `Watch::tick` 之前）——
/// 成功就經「已確認消失」入口直接成事故；取消、失敗、額度未到、冷卻中，這一輪等同心跳還在動（而且不更新 Tracker：它沒有真的活著）
#[allow(clippy::too_many_arguments)]
pub fn run_round_stuck(w: &mut Watch, tracker: &mut Tracker, guard: &mut StuckGuard, o: &Observed, exited: &[Member], crashed: &[(Member, i32)], now: u64, ctx: &Round, sink: &dyn Sink) -> Option<Incident> {
    // 心跳恢復了：下次再卡住要能再通知、再寫一次（每次卡住通知一次）
    if o.hb == Hb::Fresh {
        guard.notified = None;
        guard.unseen_logged = None;
    }
    let (Hb::Stale { secs }, Some(mux), Some((hb_key, seq))) = (o.hb, o.live, o.hb_at) else { return round(w, tracker, o, exited, crashed, now, ctx, sink, true) };
    if guard.cooling(mux, now) {
        return round(w, tracker, o, exited, crashed, now, ctx, sink, false);
    }
    // 沒有這個服務的記錄（ASN 剛啟動）：結束了也沒有夥伴名單可以接回，夥伴會斷線，所以這一輪先不處置。
    // 這一輪的 tick 會記下 seen，下一輪就照常判斷（判 Stale 本來就要 90 秒，實際上只會跳過一兩輪）
    if !w.seen_mux_is(mux) {
        if guard.unseen_logged != Some(mux) {
            guard.unseen_logged = Some(mux);
            sink.record(&format!("終端服務卡住（心跳停了超過 {secs} 秒），但沒有服務紀錄，這輪先不處置"));
        }
        return round(w, tracker, o, exited, crashed, now, ctx, sink, false);
    }
    // 處置一定接著接回：額度未到就不結束，只通知本人一次
    if !w.resume_quota_ok(now) {
        if guard.notified != Some(mux) {
            guard.notified = Some(mux);
            // 走現有的事故通知管道（只帶人數與「沒有接回」，後台文字固定）；白話說明經 sink.record 寫進 mux.log（ui_log 只有有畫面的建置才有，這裡不用）
            let line = format!("{STUCK_HELD_TEXT}（心跳停了超過 {secs} 秒）");
            sink.record(&line);
            queue_notice(ctx.work_dir, o.partners.len(), false, now);
        }
        return round(w, tracker, o, exited, crashed, now, ctx, sink, false);
    }
    match sink.dispose_stuck(hb_key, seq) {
        Disposal::Done => return after_stuck_done(w, tracker, o, mux, secs, exited, crashed, now, ctx, sink),
        Disposal::Cancelled(why) => {
            guard.cancelled = Some((mux, now));
            sink.record(&format!("終端服務卡住（心跳停了超過 {secs} 秒）：{why}"));
        }
        Disposal::Busy => {}
    }
    round(w, tracker, o, exited, crashed, now, ctx, sink, false)
}

/// `Watch::tick` 之前：記下正常結束的，當掉的擱一邊（回要併進事故的那幾位）。
/// 手上沒有紀錄（例如本人上次結束了 ASN）就不接回：當掉的照舊當自己結束，只寫紀錄（#2578 S0）
fn take_in_ended(w: &mut Watch, exited: &[Member], crashed: &[(Member, i32)], now: u64, sink: &dyn Sink) -> Vec<(Member, i32)> {
    let had_record = w.has_record();
    w.note_exited(exited, now);
    if crashed.is_empty() {
        return Vec::new();
    }
    if !had_record {
        let ended: Vec<Member> = crashed.iter().map(|(m, _)| m.clone()).collect();
        w.note_exited(&ended, now);
        sink.record(&format!("{}：{}；啟動時沒有監看紀錄，不接回", crash_reason(crashed), labels(&ended).join("、")));
        return Vec::new();
    }
    w.set_aside_crashed(crashed)
}

/// 事故原因：服務的原因後面接「夥伴當掉」那一句；沒有當掉的就是原本那一句
fn with_crash(service: String, crashed: &[(Member, i32)]) -> String {
    if crashed.is_empty() {
        service
    } else {
        format!("{service}；{}", crash_reason(crashed))
    }
}

#[allow(clippy::too_many_arguments)]
fn round(w: &mut Watch, tracker: &mut Tracker, o: &Observed, exited: &[Member], crashed: &[(Member, i32)], now: u64, ctx: &Round, sink: &dyn Sink, observe: bool) -> Option<Incident> {
    let held = take_in_ended(w, exited, crashed, now, sink);
    let service = w.tick(o, now);
    // 併入要早於下面「空名單且正常結束不算事故」的判斷
    let merged = w.merge_crashed(service, &held, now);
    write_state(ctx.state_file, w, now);
    if let Some(why) = w.take_swallowed() {
        sink.record(&why);
    }
    // 事故的原因與最後活著的時間要先讀（observe 會換掉控制代碼、更新時間）。只有夥伴當掉的事故跟服務無關，不讀控制代碼
    let info = matches!(merged, Some((_, false))).then(|| {
        let pid = tracker.held_pid();
        (tracker.take_reason(), tracker.last_alive_ms, sink.event_text(pid))
    });
    if observe {
        tracker.observe(o, now, &|pid| sink.open(pid));
    }
    let (inc, crash_only) = merged?;
    if !crash_only && super::watch_ledger::left_for_next_start(w) {
        return None;
    }
    let (reason, last_alive, event) = info.unwrap_or_default();
    if empty_normal_exit(&inc, &reason) {
        sink.record(&format!("終端服務結束了但不算事故：裡面沒有夥伴、結束碼正常（{reason}）"));
        return None;
    }
    let reason = if crash_only { crash_reason(&held) } else { with_crash(reason, &held) };
    report(&inc, &reason, last_alive, event.as_deref(), o.keyless, now, ctx, sink);
    Some(inc)
}

/// 事故：寫紀錄、排通知、交給接回。`keyless`＝終端對照表裡還沒認到代號的夥伴列數（`Observed::keyless`）：
/// 它們不在事故名單內、不會被接回，有的話補一行數量，使用者才知道有視窗沒接回（#2479）
#[allow(clippy::too_many_arguments)]
fn report(inc: &Incident, reason: &str, last_alive: Option<u64>, event: Option<&str>, keyless: usize, now: u64, ctx: &Round, sink: &dyn Sink) {
    sink.record(&incident_line(inc, reason, last_alive, ctx.uptime_secs, event));
    if keyless > 0 {
        sink.record(&keyless_incident_line(keyless));
    }
    if !(inc.resume && inc.announced) {
        queue_incident_notice(ctx.work_dir, inc, now);
    }
    if !inc.partners.is_empty() {
        sink.resume(inc);
    }
}

/// 卡死的終端服務已結束、確認消失：經「已確認消失」入口當一輪事故（略過連續兩輪的懷疑）。
/// 原因是帶入的那句，不用 Tracker 讀到的結束碼（那是我們自己殺的）；Tracker 的控制代碼丟掉、最後活著的時間不更新。
/// 這個服務不是監看記著的那個（例如 ASN 剛啟動、狀態檔沒有記錄）：只寫紀錄，不報事故、不接回
#[allow(clippy::too_many_arguments)]
fn after_stuck_done(w: &mut Watch, tracker: &mut Tracker, o: &Observed, mux: (u32, u64), secs: u64, exited: &[Member], crashed: &[(Member, i32)], now: u64, ctx: &Round, sink: &dyn Sink) -> Option<Incident> {
    let held = take_in_ended(w, exited, crashed, now, sink);
    let last_alive = tracker.last_alive_ms;
    let _ = tracker.take_reason();
    if !w.seen_mux_is(mux) {
        let merged = w.merge_crashed(None, &held, now);
        write_state(ctx.state_file, w, now);
        let tail = if merged.is_some() { "服務這邊不算事故（當掉的夥伴另外處理）" } else { "不算事故、沒有接回" };
        sink.record(&format!("終端服務卡住（心跳停了超過 {secs} 秒），已結束；ASN 沒有它的記錄，{tail}"));
        let (inc, _) = merged?;
        report(&inc, &crash_reason(&held), None, None, o.keyless, now, ctx, sink);
        return Some(inc);
    }
    let gone = Observed { live: None, record: None, stopped: None, ..o.clone() };
    let service = w.tick_gone(&gone, now);
    let merged = w.merge_crashed(service, &held, now);
    write_state(ctx.state_file, w, now);
    if let Some(why) = w.take_swallowed() {
        sink.record(&why);
    }
    let Some((inc, crash_only)) = merged else {
        // 結束了卻沒有事故（例如記著的是這次開機以前的服務）：留一行，不能靜默
        sink.record(&format!("終端服務卡住（心跳停了超過 {secs} 秒），已結束；這次不算事故、沒有接回"));
        return None;
    };
    if crash_only {
        sink.record(&format!("終端服務卡住（心跳停了超過 {secs} 秒），已結束；服務這邊不算事故（當掉的夥伴另外處理）"));
        report(&inc, &crash_reason(&held), None, None, o.keyless, now, ctx, sink);
        return Some(inc);
    }
    if super::watch_ledger::left_for_next_start(w) {
        return None;
    }
    let tail = if inc.resume { "已結束並接回" } else { "已結束" };
    let reason = with_crash(format!("終端服務卡住（心跳停了超過 {secs} 秒），{tail}"), &held);
    report(&inc, &reason, last_alive, None, o.keyless, now, ctx, sink);
    Some(inc)
}


pub const RESUME_NOTICE_FILE: &str = "mux-resume-notice.json";
pub const RESUME_NOTICE_MAX: usize = 100;

pub fn queue_resume_notice(work_dir: &Path, broke: usize, failed: &[String], now_ms: u64, renamed: &[String]) {
    if work_dir.as_os_str().is_empty() || broke == 0 {
        return;
    }
    let failed: Vec<&String> = failed.iter().take(RESUME_NOTICE_MAX).collect();
    let broke = broke.clamp(failed.len(), RESUME_NOTICE_MAX);
    let mut body = serde_json::json!({ "count": broke, "resumed": broke - failed.len(), "failed": failed, "at": now_ms });
    add_renamed(&mut body, renamed);
    write_resume_notice(work_dir, &body);
}

fn add_renamed(body: &mut serde_json::Value, renamed: &[String]) {
    if !renamed.is_empty() {
        body["renamed"] = serde_json::json!(renamed.iter().take(RESUME_NOTICE_MAX).collect::<Vec<_>>());
    }
}

fn write_resume_notice(work_dir: &Path, body: &serde_json::Value) {
    // 通知（不是信件）：掉了只是少一則提示，純狀態
    let _ = crate::settings::atomic::write(&work_dir.join(RESUME_NOTICE_FILE), body.to_string().as_bytes(), crate::settings::atomic::STATE);
}

/// 排著的接回結果：（斷了幾位, 接回幾位, 沒接回的名字, 完成時間）。沒有或壞掉的檔回 None（壞檔順手刪掉）
pub fn read_resume_notice(work_dir: &Path) -> Option<(usize, usize, Vec<String>, u64)> {
    read_resume_notice_full(work_dir).map(|n| (n.count, n.resumed, n.failed, n.at))
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ResumeNotice {
    pub count: usize,
    pub resumed: usize,
    pub failed: Vec<String>,
    pub at: u64,
    pub cause: String,
    pub resumed_names: Vec<String>,
    pub reasons: Vec<String>,
    pub renamed: Vec<String>,
}

pub fn queue_resume_result(work_dir: &Path, cause: &str, resumed: &[String], failed: &[String], reasons: &[&str], now_ms: u64, renamed: &[String]) {
    if work_dir.as_os_str().is_empty() || resumed.len() + failed.len() == 0 {
        return;
    }
    let failed: Vec<&String> = failed.iter().take(RESUME_NOTICE_MAX).collect();
    let resumed: Vec<&String> = resumed.iter().take(RESUME_NOTICE_MAX - failed.len()).collect();
    let mut body = serde_json::json!({ "count": resumed.len() + failed.len(), "resumed": resumed.len(), "failed": failed, "at": now_ms, "cause": cause, "resumed_names": resumed, "reasons": reasons });
    add_renamed(&mut body, renamed);
    write_resume_notice(work_dir, &body);
}

pub fn read_resume_notice_full(work_dir: &Path) -> Option<ResumeNotice> {
    let f = work_dir.join(RESUME_NOTICE_FILE);
    let text = std::fs::read_to_string(&f).ok()?;
    let parsed = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|v| {
        let count = usize::try_from(v.get("count")?.as_u64()?).ok()?;
        let resumed = usize::try_from(v.get("resumed")?.as_u64()?).ok()?;
        let names = |key: &str| -> Vec<String> { v.get(key).and_then(|a| a.as_array()).map(|a| a.iter().filter_map(|n| n.as_str().map(String::from)).collect()).unwrap_or_default() };
        let failed: Vec<String> = v.get("failed")?.as_array()?.iter().filter_map(|n| n.as_str().map(String::from)).collect();
        let cause = v.get("cause").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
        Some(ResumeNotice {
            count: count.min(RESUME_NOTICE_MAX),
            resumed: resumed.min(RESUME_NOTICE_MAX),
            failed,
            at: v.get("at").and_then(serde_json::Value::as_u64).unwrap_or(0),
            resumed_names: names("resumed_names"),
            reasons: names("reasons"),
            cause,
            renamed: names("renamed"),
        })
    });
    if parsed.is_none() {
        let _ = std::fs::remove_file(&f);
    }
    parsed
}

pub fn clear_resume_notice(work_dir: &Path) {
    let _ = std::fs::remove_file(work_dir.join(RESUME_NOTICE_FILE));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t1818_接回結果檔_寫了讀得到_人數對得上_壞檔當沒有() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read_resume_notice(d.path()), None);
        queue_resume_notice(d.path(), 3, &["丙".to_string()], 42, &[]);
        assert_eq!(read_resume_notice(d.path()), Some((3, 2, vec!["丙".to_string()], 42)));
        clear_resume_notice(d.path());
        assert_eq!(read_resume_notice(d.path()), None);
        queue_resume_notice(d.path(), 0, &[], 1, &[]);
        assert_eq!(read_resume_notice(d.path()), None, "沒有人斷就不通知");
        std::fs::write(d.path().join(RESUME_NOTICE_FILE), "壞掉").unwrap();
        assert_eq!(read_resume_notice(d.path()), None);
        assert!(!d.path().join(RESUME_NOTICE_FILE).exists());
        queue_resume_notice(Path::new(""), 1, &[], 1, &[]);
        assert!(!Path::new(RESUME_NOTICE_FILE).exists(), "沒有工作資料夾不寫到目前目錄");
    }

    // ---- #1897 ④ 判斷切換＋卡死處置 ----

    use super::super::mux_watch::{clear_notice, read_notice, TICK_MS};
    use std::cell::{Cell, RefCell};

    const M1: (u32, u64) = (100, 20_000_000);

    /// 假接收端：處置的結果由測試給，記下呼叫次數
    struct Rig {
        dispose: RefCell<Disposal>,
        disposed: Cell<u32>,
        records: RefCell<Vec<String>>,
        resumes: RefCell<Vec<(Vec<Member>, bool)>>,
        /// 最後一次處置收到的（心跳所屬的 mux, seq）
        args: Cell<Option<((u32, u64), u64)>>,
        /// 開得到控制代碼時，讀出來的結束碼（None＝開不到控制代碼）
        exit: Cell<Option<u32>>,
    }
    struct Code(u32);
    impl ProcHandle for Code {
        fn exit_code(&self) -> Option<u32> {
            Some(self.0)
        }
    }
    impl Rig {
        fn new(d: Disposal) -> Rig {
            Rig { dispose: RefCell::new(d), disposed: Cell::new(0), records: RefCell::new(vec![]), resumes: RefCell::new(vec![]), args: Cell::new(None), exit: Cell::new(None) }
        }
        fn log(&self) -> String {
            self.records.borrow().join("\n")
        }
    }
    impl Sink for Rig {
        fn open(&self, _pid: u32) -> Option<Box<dyn ProcHandle>> {
            self.exit.get().map(|c| Box::new(Code(c)) as Box<dyn ProcHandle>)
        }
        fn event_text(&self, _pid: Option<u32>) -> Option<String> {
            None
        }
        fn record(&self, line: &str) {
            self.records.borrow_mut().push(line.to_string());
        }
        fn resume(&self, inc: &Incident) {
            self.resumes.borrow_mut().push((inc.partners.clone(), inc.resume));
        }
        fn dispose_stuck(&self, expected: (u32, u64), seq: u64) -> Disposal {
            self.args.set(Some((expected, seq)));
            self.disposed.set(self.disposed.get() + 1);
            self.dispose.borrow().clone()
        }
    }

    fn obs(live: Option<(u32, u64)>, hb: Hb) -> Observed {
        let hb_at = matches!(hb, Hb::Stale { .. }).then_some((M1, 50));
        Observed { live, partners: if live.is_some() { s(&["甲", "乙"]) } else { vec![] }, hb, hb_at, ..Default::default() }
    }

    struct Env {
        dir: tempfile::TempDir,
        w: Watch,
        tr: Tracker,
        guard: StuckGuard,
    }
    impl Env {
        fn new() -> Env {
            Env { dir: tempfile::tempdir().unwrap(), w: Watch::default(), tr: Tracker::new(false), guard: StuckGuard::default() }
        }
        fn round(&mut self, o: &Observed, now: u64, sink: &Rig) -> Option<Incident> {
            self.ended(o, &[], &[], now, sink)
        }
        /// 同 `round`，帶這一輪正常結束與當掉的名單
        fn ended(&mut self, o: &Observed, exited: &[&str], crashed: &[&str], now: u64, sink: &Rig) -> Option<Incident> {
            let file = self.dir.path().join(crate::launch::mux_watch::STATE_FILE);
            let ctx = Round { state_file: &file, work_dir: self.dir.path(), uptime_secs: 600 };
            let exited: Vec<Member> = s(exited);
            let crashed: Vec<(Member, i32)> = s(crashed).into_iter().map(|m| (m, CRASH)).collect();
            run_round_stuck(&mut self.w, &mut self.tr, &mut self.guard, o, &exited, &crashed, now, &ctx, sink)
        }
        /// 收發室讀到的（確定中斷還沒接回的, 確定自己結束的）
        fn mail_view(&self, now: u64) -> (Vec<Member>, Vec<Member>) {
            let file = self.dir.path().join(crate::launch::mux_watch::STATE_FILE);
            (crate::launch::mux_watch::pending_split(&file, now).0, crate::launch::mux_watch::exited_members(&file, now))
        }
        /// 活著且心跳正常兩輪（記下 mux 與夥伴）
        fn warm(&mut self, sink: &Rig) {
            for i in 0..2 {
                assert_eq!(self.round(&obs(Some(M1), Hb::Fresh), i * TICK_MS, sink), None);
            }
        }
    }

    const STALE_AT: u64 = 5 * TICK_MS;

    #[test]
    fn t1897_心跳停_程序在_額度可用_處置後一輪就成事故_原因是帶入的那句() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let inc = e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT, &rig).expect("處置成功，這一輪就是事故（不用等兩輪）");
        assert_eq!((inc.partners.clone(), inc.resume), (s(&["甲", "乙"]), true));
        assert_eq!(rig.disposed.get(), 1);
        let line = rig.log();
        assert!(line.contains("終端服務卡住（心跳停了超過 120 秒），已結束並接回"), "{line}");
        assert!(!line.contains("結束碼"), "不用 taskkill 的結束碼：{line}");
        assert_eq!(*rig.resumes.borrow(), vec![(inc.partners, true)], "交給接回");
        assert!(crate::launch::mux_watch::read_notice(e.dir.path()).is_some(), "事故通知排出去了");
        assert_eq!(e.round(&obs(None, Hb::NotSupported), STALE_AT + TICK_MS, &rig), None, "同一次事故不報第二次");
    }

    #[test]
    fn t1897_處置收到判停那一輪的_mux_與_seq_沒有就不處置() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT, &rig);
        assert_eq!(rig.args.get(), Some((M1, 50)), "把心跳所屬的 mux 與停在的 seq 交給處置去核對");
        // 沒有判停那一輪的資訊：不處置，照舊判斷
        let (mut e2, rig2) = (Env::new(), Rig::new(Disposal::Done));
        e2.warm(&rig2);
        let o = Observed { hb_at: None, ..obs(Some(M1), Hb::Stale { secs: 120 }) };
        assert_eq!(e2.round(&o, STALE_AT, &rig2), None);
        assert_eq!(rig2.disposed.get(), 0);
    }

    #[test]
    fn t1897_心跳恢復後_下次再卡住_再通知一次() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        e.w.last_resume_at = Some(STALE_AT - 60_000);
        e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT, &rig);
        assert!(read_notice(e.dir.path()).is_some(), "第一次卡住：通知");
        clear_notice(e.dir.path());
        e.round(&obs(Some(M1), Hb::Stale { secs: 150 }), STALE_AT + TICK_MS, &rig);
        assert_eq!(read_notice(e.dir.path()), None, "同一次卡住只通知一次");
        // 心跳回來了
        e.round(&obs(Some(M1), Hb::Fresh), STALE_AT + 2 * TICK_MS, &rig);
        e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT + 6 * TICK_MS, &rig);
        assert!(read_notice(e.dir.path()).is_some(), "又卡住了：再通知一次");
        assert_eq!(rig.disposed.get(), 0);
    }

    #[test]
    fn t1897_額度未到_不結束_只通知一次() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        e.w.last_resume_at = Some(STALE_AT - 60_000); // 一分鐘前才接回過
        for i in 0..4 {
            assert_eq!(e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT + i * TICK_MS, &rig), None);
            if i == 0 {
                assert_eq!(read_notice(e.dir.path()).map(|n| (n.0, n.1)), Some((2, false)), "走現有的事故通知：2 位夥伴、沒有接回");
                clear_notice(e.dir.path());
            }
        }
        assert_eq!(rig.disposed.get(), 0, "額度未到不結束程序");
        assert_eq!(read_notice(e.dir.path()), None, "只通知一次");
        assert_eq!(rig.records.borrow().len(), 1, "mux.log 也只寫一行：{}", rig.log());
        assert!(rig.log().contains(STUCK_HELD_TEXT), "{}", rig.log());
    }

    #[test]
    fn t1897_處置取消_這一輪等同_fresh_tracker_不更新_五分鐘內不重判() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Cancelled("心跳停了但連得上，沒有結束".into())));
        e.warm(&rig);
        let before = e.tr.last_alive_ms;
        assert_eq!(e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT, &rig), None, "取消：沒有事故");
        assert_eq!(e.round(&obs(Some(M1), Hb::Stale { secs: 150 }), STALE_AT + TICK_MS, &rig), None);
        assert_eq!(rig.disposed.get(), 1, "取消後五分鐘內不重判同一個 mux");
        assert_eq!(e.tr.last_alive_ms, before, "Stale 的那幾輪不更新 Tracker（它沒有真的活著）");
        assert!(rig.log().contains("連得上，沒有結束"), "取消的原因寫進紀錄：{}", rig.log());
        // 這輪等同 fresh：之後 mux 真的不見了，仍照舊「連續兩輪」才算
        assert_eq!(e.round(&obs(None, Hb::NotSupported), STALE_AT + 2 * TICK_MS, &rig), None);
        assert!(e.round(&obs(None, Hb::NotSupported), STALE_AT + 3 * TICK_MS, &rig).is_some());
        // 五分鐘過了又可以判
        let (mut e2, rig2) = (Env::new(), Rig::new(Disposal::Cancelled("x".into())));
        e2.warm(&rig2);
        e2.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT, &rig2);
        e2.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT + STUCK_COOLDOWN_MS + 1, &rig2);
        assert_eq!(rig2.disposed.get(), 2);
    }

    #[test]
    fn t1897_鎖被占著_這輪不處理_下一輪再來_不進冷卻() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Busy));
        e.warm(&rig);
        assert_eq!(e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT, &rig), None);
        assert_eq!(e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), STALE_AT + TICK_MS, &rig), None);
        assert_eq!(rig.disposed.get(), 2);
    }

    #[test]
    fn t1897_沒有_seen_不處置_只寫_log_一次_下一輪有_seen_才處置() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        // ASN 剛啟動、沒有任何記錄就看到卡死的 mux：結束了也沒有名單可以接回，夥伴會斷線，所以先不處置
        assert_eq!(e.round(&obs(Some(M1), Hb::Stale { secs: 120 }), 0, &rig), None);
        assert_eq!(rig.disposed.get(), 0, "沒有 seen 不處置");
        assert_eq!(rig.records.borrow().len(), 1, "{}", rig.log());
        assert!(rig.log().contains("沒有服務紀錄，這輪先不處置"), "{}", rig.log());
        // 這一輪已記下 seen：下一輪照常判斷，而且 log 不再寫
        let inc = e.round(&obs(Some(M1), Hb::Stale { secs: 150 }), TICK_MS, &rig).expect("有 seen 了，處置後成事故");
        assert_eq!((rig.disposed.get(), inc.resume), (1, true));
        assert_eq!(rig.log().matches("沒有服務紀錄").count(), 1, "每個 mux 只寫一次");
    }

    #[test]
    fn t1897_程序已死_走舊路徑_心跳不讓它活著() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        // live 是 None（程序死了），心跳檔留著舊的、讀起來是停了
        assert_eq!(e.round(&obs(None, Hb::Stale { secs: 300 }), STALE_AT, &rig), None, "舊路徑：第一輪只是懷疑");
        assert!(e.round(&obs(None, Hb::Stale { secs: 330 }), STALE_AT + TICK_MS, &rig).is_some(), "第二輪才算");
        assert_eq!(rig.disposed.get(), 0, "死的不處置");
    }

    #[test]
    fn t1897_沒有心跳或讀不到_卡死照舊不報() {
        for hb in [Hb::NotSupported, Hb::Unreadable, Hb::Fresh] {
            let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
            e.warm(&rig);
            for i in 0..10 {
                assert_eq!(e.round(&obs(Some(M1), hb), STALE_AT + i * TICK_MS, &rig), None, "{hb:?}：程序在就是活著，舊版卡死判不出來");
            }
            assert_eq!(rig.disposed.get(), 0, "{hb:?}");
        }
    }

    #[test]
    fn t1897_舊的_stopped_記號不會把卡死處置的事故吃掉() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let o = Observed { stopped: Some((M1.0, 1)), ..obs(Some(M1), Hb::Stale { secs: 120 }) };
        assert!(e.round(&o, STALE_AT, &rig).is_some());
    }

    #[test]
    fn t1897_空的服務卡死_也報一次_不接回() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        let empty = |hb| Observed { live: Some(M1), partners: vec![], hb, hb_at: matches!(hb, Hb::Stale { .. }).then_some((M1, 50)), ..Default::default() };
        e.round(&empty(Hb::Fresh), 0, &rig);
        let inc = e.round(&empty(Hb::Stale { secs: 120 }), STALE_AT, &rig).expect("沒有夥伴也要有訊號");
        assert!(inc.partners.is_empty() && !inc.resume);
        assert_eq!(rig.resumes.borrow().len(), 0);
        let line = rig.log();
        assert!(line.contains("已結束") && !line.contains("已結束並接回"), "沒有接回就不能寫並接回：{line}");
    }

    /// #1837：正常結束的空服務不算事故，但要在 mux.log 留一行（拿掉那行就紅）
    #[test]
    fn t1837_空服務正常結束_不算事故_但留一行_不含夥伴名字() {
        let rig = Rig::new(Disposal::Done);
        rig.exit.set(Some(0));
        let mut e = Env { tr: Tracker::new(true), ..Env::new() };
        let empty_live = Observed { live: Some(M1), ..Default::default() };
        assert_eq!(e.round(&empty_live, 0, &rig), None);
        assert_eq!(e.round(&obs(None, Hb::NotSupported), TICK_MS, &rig), None, "第一輪只是懷疑");
        assert_eq!(e.round(&obs(None, Hb::NotSupported), 2 * TICK_MS, &rig), None, "正常結束的空服務不算事故");
        let log = rig.log();
        assert!(log.contains("不算事故") && log.contains("沒有夥伴"), "{log}");
        assert_eq!(rig.records.borrow().len(), 1, "只寫一次：{log}");
        e.round(&obs(None, Hb::NotSupported), 3 * TICK_MS, &rig);
        assert_eq!(rig.records.borrow().len(), 1, "下一輪不重複寫");
    }

    /// #1837：記著的服務早於這次開機，換服務不算事故，mux.log 要寫出是這一條，且只寫一次
    #[test]
    fn t1837_記著的服務早於開機_換服務不算事故_留一行_只寫一次() {
        let rig = Rig::new(Disposal::Done);
        let mut e = Env::new();
        e.w = Watch::load(&e.dir.path().join("none.json"), Some(1_000_000));
        e.round(&Observed { live: Some((10, 500_000)), partners: vec!["機密夥伴名".into()], ..Default::default() }, 600_000, &rig);
        let fresh = Observed { live: Some((20, 1_100_000)), ..Default::default() };
        assert_eq!(e.round(&fresh, 1_200_000, &rig), None);
        let log = rig.log();
        assert!(log.contains("是這次開機以前的") && log.contains("程序 10") && log.contains("500 秒") && log.contains("夥伴 1 位"), "{log}");
        assert!(!log.contains("機密夥伴名"), "不記名字：{log}");
        e.round(&fresh, 1_300_000, &rig);
        assert_eq!(rig.records.borrow().len(), 1, "同一個情況只寫一次");
    }

    // ---- #2578 S0 夥伴當掉併進事故 ----

    /// 0xC0000409
    const CRASH: i32 = -1_073_740_791;
    const M2: (u32, u64) = (200, 30_000_000);

    /// 服務 `mux` 活著、裡面看得到 `names`
    fn at(mux: (u32, u64), names: &[&str]) -> Observed {
        Observed { live: Some(mux), partners: s(names), ..Default::default() }
    }

    fn s(names: &[&str]) -> Vec<Member> {
        names.iter().map(|n| Member::from(*n)).collect()
    }

    fn crash_note(e: &Env) -> Option<(usize, bool)> { crate::launch::mux_watch::read_crash_notice(e.dir.path()).map(|n| (n.names.len(), n.resumed)) }

    #[test]
    fn _2578_只有當掉_進還沒接回名單_要求接回_用自己的額度() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let now = 2 * TICK_MS;
        let inc = e.ended(&at(M1, &["乙"]), &[], &["甲"], now, &rig).expect("當掉要成事故");
        assert_eq!((inc.partners.clone(), inc.resume), (s(&["甲"]), true));
        assert_eq!(*rig.resumes.borrow(), vec![(s(&["甲"]), true)]);
        assert_eq!(e.mail_view(now), (s(&["甲"]), vec![]), "信先留著，不當成自己結束");
        assert_eq!(crash_note(&e), Some((1, true)));
        assert_eq!((e.w.crash_resumed.clone(), e.w.last_resume_at), (vec![("甲".into(), now)], None), "不占服務中斷的接回額度");
        assert!(rig.log().contains("夥伴程式異常結束（結束碼 0xC0000409）"), "{}", rig.log());
    }

    #[test]
    fn _2578_兩位同時當掉_一位當掉一位正常結束各走各的() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let inc = e.ended(&at(M1, &[]), &[], &["甲", "乙", "甲"], 2 * TICK_MS, &rig).unwrap();
        assert_eq!(inc.partners, s(&["甲", "乙"]), "同名只留一筆");
        assert_eq!(rig.resumes.borrow().len(), 1, "合成一次");
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let now = 2 * TICK_MS;
        let inc = e.ended(&at(M1, &[]), &["乙"], &["甲"], now, &rig).unwrap();
        assert_eq!(inc.partners, s(&["甲"]));
        assert_eq!(e.mail_view(now), (s(&["甲"]), s(&["乙"])));
        assert_eq!(*rig.resumes.borrow(), vec![(s(&["甲"]), true)]);
    }

    #[test]
    fn _2578_同一輪有服務事故_合成一次() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let now = 2 * TICK_MS;
        let inc = e.ended(&at(M2, &[]), &[], &["甲"], now, &rig).unwrap();
        assert_eq!((inc.partners.clone(), inc.resume), (s(&["乙", "甲"]), true));
        assert_eq!(*rig.resumes.borrow(), vec![(s(&["乙", "甲"]), true)], "只接回一次");
        assert_eq!((e.w.last_resume_at, e.w.crash_resumed.len()), (Some(now), 0));
        let log = rig.log();
        assert!(log.contains("這個平台讀不到結束碼；夥伴程式異常結束"), "服務原因後接當掉那句：{log}");
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.round(&at(M1, &["甲"]), 0, &rig);
        let inc = e.ended(&at(M2, &[]), &[], &["甲"], TICK_MS, &rig).unwrap();
        assert_eq!((inc.partners.clone(), inc.resume), (s(&["甲"]), true));
        assert_eq!(e.w.last_resume_at, Some(TICK_MS));
        assert_eq!(rig.resumes.borrow().len(), 1);
    }

    #[test]
    fn _2578_停止記號吞掉服務事故_當掉仍成事故() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let o = Observed { stopped: Some((M1.0, TICK_MS)), ..at(M2, &[]) };
        let inc = e.ended(&o, &[], &["甲"], 2 * TICK_MS, &rig).expect("服務換掉是我們收的，當掉的照樣要處理");
        assert_eq!((inc.partners.clone(), inc.resume), (s(&["甲"]), true));
        assert_eq!(e.w.last_resume_at, None);
        assert!(rig.log().contains("判成我們自己停的"), "{}", rig.log());
    }

    #[test]
    fn _2578_服務第一輪看不到時當掉_不吃掉服務事故的接回額度() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let gone = obs(None, Hb::NotSupported);
        e.ended(&gone, &[], &["甲"], 2 * TICK_MS, &rig).expect("當掉的先處理");
        e.round(&gone, 3 * TICK_MS, &rig).expect("服務事故第二輪成立");
        assert_eq!(*rig.resumes.borrow(), vec![(s(&["甲"]), true), (s(&["乙"]), true)]);
    }

    #[test]
    fn _2578_十分鐘內第二次當掉不接回_之後服務中斷仍能接回() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.round(&at(M1, &["甲", "乙", "丙"]), 0, &rig);
        e.ended(&at(M1, &["乙", "丙"]), &[], &["甲"], TICK_MS, &rig).unwrap();
        let now = 2 * TICK_MS;
        let second = e.ended(&at(M1, &["丙"]), &[], &["甲"], now, &rig).unwrap();
        assert!(!second.resume, "同一位十分鐘內第二次只通知");
        assert!(e.mail_view(now).0.contains(&"甲".into()), "仍保留");
        assert_eq!(crash_note(&e), Some((1, false)));
        let service = e.round(&at(M2, &[]), 3 * TICK_MS, &rig).unwrap();
        assert_eq!((service.partners.clone(), service.resume), (s(&["丙"]), true));
        let later = e.ended(&at(M2, &[]), &[], &["甲"], TICK_MS + crate::launch::mux_watch::RESUME_GAP_MS, &rig).unwrap();
        assert!(later.resume);
    }

    #[test]
    fn _2736_不同的夥伴十分鐘內先後當掉_每一位都接回() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.round(&at(M1, &["甲", "乙", "丙"]), 0, &rig);
        e.ended(&at(M1, &["乙", "丙"]), &[], &["甲"], TICK_MS, &rig).unwrap();
        assert_eq!(crash_note(&e), Some((1, true)));
        std::fs::remove_file(e.dir.path().join(crate::launch::mux_watch::CRASH_NOTICE_FILE)).unwrap();
        e.ended(&at(M1, &["丙"]), &[], &["乙"], 6 * TICK_MS, &rig).unwrap();
        assert_eq!(crash_note(&e), None, "十分鐘內講過正在接回，後面的只寄接回結果，不多占一小時六則的額度");
        e.ended(&at(M1, &[]), &[], &["丙"], 7 * TICK_MS, &rig).unwrap();
        assert_eq!(*rig.resumes.borrow(), vec![(s(&["甲"]), true), (s(&["乙"]), true), (s(&["丙"]), true)]);
    }

    #[test]
    fn _2736_同一輪一位剛接回過一位沒有_只擋那一位_重開後還記得() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.round(&at(M1, &["甲", "乙"]), 0, &rig);
        e.ended(&at(M1, &["乙"]), &[], &["甲"], TICK_MS, &rig).unwrap();
        e.w = Watch::load(&e.dir.path().join(crate::launch::mux_watch::STATE_FILE), None);
        let both = e.ended(&at(M1, &[]), &[], &["甲", "乙"], 2 * TICK_MS, &rig).unwrap();
        assert_eq!((both.partners.clone(), both.resume, both.cooling.clone()), (s(&["甲", "乙"]), true, s(&["甲"])));
        let gap = crate::launch::mux_watch::RESUME_GAP_MS;
        let first_only = e.ended(&at(M1, &[]), &[], &["甲", "乙"], TICK_MS + gap, &rig).unwrap();
        assert_eq!(first_only.cooling, s(&["乙"]), "各自從自己上次接回算十分鐘");
    }

    #[test]
    fn _2578_啟動時沒有紀錄的當掉_不接回_照舊當自己結束() {
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        assert_eq!(e.ended(&at(M1, &[]), &[], &["甲"], 1_000, &rig), None);
        assert!(rig.resumes.borrow().is_empty());
        assert_eq!((read_notice(e.dir.path()), crash_note(&e)), (None, None));
        assert_eq!(e.mail_view(1_000), (vec![], s(&["甲"])));
        assert!(rig.log().contains("啟動時沒有監看紀錄，不接回"), "{}", rig.log());
    }

    #[test]
    fn _2578_卡死處置的每條路都帶得到當掉名單() {
        let stale = |names: &[&str]| Observed { partners: s(names), ..obs(Some(M1), Hb::Stale { secs: 120 }) };
        // 處置成功：和服務事故合成一次
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        let inc = e.ended(&stale(&["乙"]), &[], &["甲"], STALE_AT, &rig).unwrap();
        assert_eq!((inc.partners.clone(), inc.resume), (s(&["乙", "甲"]), true));
        assert_eq!(rig.resumes.borrow().len(), 1);
        assert!(rig.log().contains("已結束並接回；夥伴程式異常結束"), "{}", rig.log());
        // 處置取消、冷卻中、鎖被占著：照樣處理當掉的
        for d in [Disposal::Cancelled("x".into()), Disposal::Busy] {
            let (mut e, rig) = (Env::new(), Rig::new(d.clone()));
            e.warm(&rig);
            let inc = e.ended(&stale(&["乙"]), &[], &["甲"], STALE_AT, &rig).expect("沒處置也要處理當掉的");
            assert_eq!(inc.partners, s(&["甲"]), "{d:?}");
            if matches!(d, Disposal::Cancelled(_)) {
                let again = e.ended(&stale(&[]), &[], &["乙"], STALE_AT + TICK_MS, &rig).expect("冷卻中也要處理");
                assert_eq!(again.partners, s(&["乙"]));
            }
        }
        // 服務接回額度未到
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        e.w.last_resume_at = Some(STALE_AT - 60_000);
        assert_eq!(e.ended(&stale(&["乙"]), &[], &["甲"], STALE_AT, &rig).unwrap().partners, s(&["甲"]));
        // 沒有服務紀錄（監看記著的是別的服務、但還沒接回名單非空，算有紀錄）
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.warm(&rig);
        e.round(&at(M2, &[]), 2 * TICK_MS, &rig);
        assert_eq!(e.ended(&stale(&[]), &[], &["丙"], STALE_AT, &rig).unwrap().partners, s(&["丙"]));
        // 處置成功但服務事故被吞掉（記著的是這次開機以前的服務）
        let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
        e.w = Watch::load(&e.dir.path().join("none.json"), Some(40_000_000));
        e.warm(&rig);
        let inc = e.ended(&stale(&["乙"]), &[], &["甲"], STALE_AT, &rig).expect("服務事故被吞掉，當掉仍成事故");
        assert_eq!((rig.disposed.get(), inc.partners.clone()), (1, s(&["甲"])));
        assert_eq!(*rig.resumes.borrow(), vec![(s(&["甲"]), true)]);
        assert!(rig.log().contains("服務這邊不算事故"), "{}", rig.log());
    }

    /// #1837：判成我們自己停的，換服務不算事故，要寫出是這一條
    #[test]
    fn t1837_判成我們自己停的_不算事故_留一行() {
        let rig = Rig::new(Disposal::Done);
        let mut e = Env::new();
        e.round(&obs(Some(M1), Hb::NotSupported), 10_000, &rig);
        let mut gone = obs(None, Hb::NotSupported);
        gone.stopped = Some((M1.0, 20_000));
        e.round(&gone, 40_000, &rig);
        assert_eq!(e.round(&gone, 70_000, &rig), None);
        let log = rig.log();
        assert!(log.contains("判成我們自己停的") && log.contains(&format!("程序 {}", M1.0)) && log.contains("夥伴 2 位"), "{log}");
        assert!(!log.contains('甲'), "不記名字：{log}");
        e.round(&gone, 100_000, &rig);
        assert_eq!(rig.records.borrow().len(), 1, "只寫一次");
    }

    // #2479：事故紀錄補「還沒認到代號的視窗」數量（測試放在 launch/mux_round_keyless_tests.rs，共用上面的 Rig／Env）
    include!("mux_round_keyless_tests.rs");
}
