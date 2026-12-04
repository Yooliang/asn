#[test]
fn 終端服務中斷_存檔有的照存檔接_沒有記到的列進沒有接回_不無聲略過() {
    let known = vec![entry("甲"), {
        let mut e = entry("乙");
        e.engine = "pi".into();
        e
    }];
    let es = crash_entries(&members(&["甲", "乙", "丙"]), known, &Default::default());
    assert_eq!(es.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲", "乙", "丙"], "順序照名單");
    assert!(crate::bridge::roster::valid_sid(&es[0].facts.session), "存檔有的帶原本的對話編號");
    // pi 視窗與沒記到的：不帶對話編號、引擎改成 claude 讓 run 走「沒有記到原本的對話編號」那條
    assert!(es[1].facts.session.is_empty() && es[2].facts.session.is_empty());
    let f = Fake::new();
    let st = run(es, &f);
    assert_eq!(st.resumed, ["甲"]);
    assert_eq!(st.failed.iter().map(|x| (x.name.as_str(), x.reason.as_str())).collect::<Vec<_>>(), [("乙", NO_SESSION), ("丙", NO_SESSION)]);
}

#[test]
fn 結果帶原因_重開機是空的不寫出來_終端服務中斷才寫() {
    let boot = Status { state: "done", total: 1, resumed: vec!["甲".into()], failed: vec![], at: 1, cause: "", native: vec![], skipped: vec![] };
    assert!(!serde_json::to_string(&boot).unwrap().contains("cause"), "重開機的結果檔和以前一樣");
    let mux = Status { cause: super::super::mux_watch::CAUSE, ..boot };
    let v: serde_json::Value = serde_json::to_value(&mux).unwrap();
    assert_eq!(v["cause"], "共用的終端服務中斷了");
    let f = Fake::new();
    assert_eq!(run(vec![entry("甲")], &f).cause, "", "預設原因是空的");
}

/// 2470：已經開著、別條路正在開的夥伴不重開也不算失敗，但名字與原因記進 skipped（畫面不能把它們當成不在記錄裡）；
/// 本人封存而排掉的也記下。沒有這種夥伴時結果檔不多寫欄位（通知頁讀的檔和以前一樣）
#[test]
fn _2470_沒有重開的夥伴記進_skipped() {
    let mut f = Fake::new();
    f.live = vec![sid("已開著")];
    f.fail_launch = vec![sid("別條路開的")];
    let st = run(vec![entry("已開著"), entry("別條路開的"), entry("正常")], &f);
    assert_eq!(st.total, 1, "兩位沒重開，不算在這次要接回的數字裡");
    assert_eq!(st.resumed, ["正常"]);
    assert!(st.failed.is_empty(), "不是失敗");
    assert_eq!(st.skipped.iter().map(|s| (s.name.as_str(), s.reason.as_str())).collect::<Vec<_>>(), [("已開著", "已經開著"), ("別條路開的", "正在由別的地方開")]);
    let v = serde_json::to_value(&st).unwrap();
    assert_eq!(v["skipped"][0]["name"], "已開著");
    let none = run(vec![entry("正常")], &Fake::new());
    assert!(!serde_json::to_string(&none).unwrap().contains("skipped"), "沒有就不寫這一欄");
    // 本人封存：名單裡被排掉的記下，名單外的不記
    let archived: HashSet<PartnerId> = [test_id("封存了"), test_id("不在名單")].into_iter().collect();
    let sk = archived_skips(&members(&["甲", "封存了"]), &archived);
    assert_eq!(sk, [Skipped { name: "封存了".into(), reason: "本人封存".into() }]);
    // 通知頁讀的結果檔：寫得出去、讀回來帶 skipped
    let d = tempfile::tempdir().unwrap();
    write_status(d.path(), &st);
    assert_eq!(read_status(d.path())["skipped"][1]["reason"], "正在由別的地方開");
}

#[cfg(feature = "gui")]
#[test]
fn _1860f_重啟的接回_原因寫重啟_中斷照舊() {
    assert_eq!(WHY_RESTART.cause, "重啟");
    assert_eq!(WHY_CRASH.cause, "共用的終端服務中斷了", "原本 mux_watch 的原因不變");
    // 十分鐘內第二次（不接回）那條路，原因也跟著呼叫端給的走
    let d = tempfile::tempdir().unwrap();
    let st = resume_entries_why(d.path(), vec![entry("甲")], false, WHY_RESTART, &Fake::new(), || ());
    assert_eq!(st.cause, "重啟");
    let st = resume_entries(d.path(), vec![entry("甲")], false, &Fake::new(), || ());
    assert_eq!(st.cause, super::super::mux_watch::CAUSE, "原路徑行為不變");
}

#[cfg(feature = "gui")]
#[test]
fn _1860f_重啟的接回_不排中斷通知_原路徑照排() {
    let d = tempfile::tempdir().unwrap();
    resume_entries_why(d.path(), vec![entry("甲")], true, WHY_RESTART, &Fake::new(), || ());
    assert!(super::super::mux_round::read_resume_notice(d.path()).is_none(), "本人按的重啟不用發「中斷」通知");
    resume_entries(d.path(), vec![entry("甲")], true, &Fake::new(), || ());
    assert!(super::super::mux_round::read_resume_notice(d.path()).is_some(), "原本 mux_watch 的路徑照排通知");
}

/// 一審複看 2：使用者重啟後的接回（真的呼叫 after_mux_restart 與重啟原因的接回）不動監看存的冷卻紀錄
#[cfg(feature = "gui")]
#[test]
fn _1860f_重啟的接回_不改冷卻紀錄() {
    use super::super::mux_watch::{Watch, STATE_FILE};
    use super::super::watch_ledger::write_state;
    let (work, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let file = work.path().join(STATE_FILE);
    let mut w = Watch::default();
    w.last_resume_at = Some(7);
    write_state(&file, &mut w, 1);
    let before = std::fs::read_to_string(&file).unwrap();
    // 名單是空的：不會真的開任何視窗，但整條 after_mux_restart 照走
    after_mux_restart(work.path(), data.path(), &[]);
    assert_eq!(Watch::load(&file, None).last_resume_at, Some(7), "after_mux_restart 不動冷卻紀錄");
    // 有人要接回（假的接回動作）：原因寫重啟，同樣不動
    let st = resume_entries_why(work.path(), vec![entry("甲")], true, WHY_RESTART, &Fake::new(), || ());
    assert_eq!(st.total, 1);
    assert_eq!(Watch::load(&file, None).last_resume_at, Some(7), "接回不動冷卻紀錄");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), before, "監看的狀態檔整份沒被改");
    // 對照：紀錄確實讀得到、冷卻確實在算（不是讀不到才「沒變」）
    let w2 = Watch::load(&file, None);
    assert!(w2.resume_quota_ok(7 + super::super::mux_watch::RESUME_GAP_MS));
    assert!(!w2.resume_quota_ok(8));
}

/// 2470 二審缺口：本人封存那一路的接線。事先排掉的封存夥伴要一路帶進結果的 skipped（接回與不接回兩條路都要），
/// 而且正式環境（after_mux 算好、RealDeps 帶入）那兩段接線不能被拿掉
#[cfg(feature = "gui")]
#[test]
fn _2470_本人封存的夥伴經事先排掉的名單帶進結果() {
    let archived: HashSet<PartnerId> = [test_id("封存了")].into_iter().collect();
    let list = members(&["甲", "封存了"]);
    let mut f = Fake::new();
    f.pre = archived_skips(&list, &archived);
    let d = tempfile::tempdir().unwrap();
    let want = [("封存了", "本人封存")];
    fn got(st: &Status) -> Vec<(&str, &str)> {
        st.skipped.iter().map(|s| (s.name.as_str(), s.reason.as_str())).collect()
    }
    // 接回的路：名單只剩沒封存的，封存的記在 skipped，且寫進給畫面讀的結果檔
    let entries = crash_entries(&list, vec![entry("甲")], &archived);
    let st = resume_entries_why(d.path(), entries, true, WHY_RESTART, &f, || ());
    assert_eq!(st.resumed, ["甲"]);
    assert_eq!(got(&st), want, "接回的路要帶出本人封存");
    // 十分鐘內第二次、不接回的路也一樣
    let st = resume_entries_why(d.path(), vec![entry("甲")], false, WHY_RESTART, &f, || ());
    assert_eq!(got(&st), want, "不接回的路也要帶出本人封存");
    // 正式環境的接線（含 RealDeps 不帶就會漏）：用原始碼釘住
    let me = &crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs"));
    let am = me.split("fn after_mux(").nth(1).unwrap().split("pub fn ").next().unwrap();
    assert!(am.contains("archived_skips(members, &known.archived_ids())") && am.contains("pre_skipped }"), "after_mux 要算封存名單並交給 RealDeps");
    let rd = me.split("impl Deps for RealDeps").nth(1).unwrap();
    let sb = rd.split("fn skipped_before").nth(1).unwrap().split("fn ").next().unwrap();
    assert!(sb.contains("self.pre_skipped.clone()"), "RealDeps 的 skipped_before 要回 pre_skipped");
}

#[test]
fn _1860f_重啟的接回_不經監看_不計十分鐘冷卻() {
    let src = include_str!("../auto_resume.rs");
    let f = src.split("pub fn after_mux_restart").nth(1).unwrap().split("pub fn ").next().unwrap();
    assert!(f.contains("after_mux(") && f.contains("WHY_RESTART"), "重啟一律接回、原因寫重啟");
    // 「不計冷卻」的行為證明在 mux_watch 的 t1860f_帶停止記號的換服務 測試（Watch::tick）
    let lib = crate::settings::src_scan::module_source("lib.rs");
    let cmd = lib.split("async fn task_manager_restart_mux").nth(1).unwrap().split("async fn ").next().unwrap();
    assert!(cmd.contains("after_mux_restart") && !cmd.contains("after_mux_crash") && !cmd.contains("last_resume_at"), "重啟指令走重啟的接回");
}

#[test]
fn 使用者結束_留記號在機器資料夾_資料夾是空的_截圖模式_不亂寫() {
    let d = tempfile::tempdir().unwrap();
    note_user_quit(d.path());
    assert!(d.path().join(QUIT_MARK).exists());
    // 空路徑：不能在目前所在的資料夾留下記號
    let here = std::env::current_dir().unwrap().join(QUIT_MARK);
    let existed = here.exists();
    note_user_quit(Path::new(""));
    assert_eq!(here.exists(), existed, "空資料夾不該寫出檔案");
}

#[test]
fn 守門_自動接回開窗前併入本機同意過的資料夾() {
    let me = &crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs"));
    assert!(me.contains("super::cwds::allow_consented(&mut config, &e.facts.cwd, &self.data_dir)"));
    let i = me.find("allow_consented").unwrap();
    let j = me.find("start_resumed_window(").unwrap();
    assert!(i < j, "要先併白名單才開窗");
}

#[test]
fn 重開自動接回和橋看同一個_session_資料夾() {
    let me = &crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs"));
    let core = &crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/core.rs"));
    assert!(me.contains("sessions: crate::bridge::core::claude_sessions_dir()"), "自動接回要用橋的來源");
    assert!(!me.contains(r#".join(".claude").join("sessions")"#), "不能自己再拼一份");
    assert!(core.contains("sessions_dir: claude_sessions_dir(),"), "橋也要走同一個來源");
    let d = crate::bridge::core::claude_sessions_dir();
    assert!(d.ends_with(std::path::Path::new(".claude").join("sessions")), "{d:?}");
}

use super::*;
use crate::launch::live_process::{cmdline_resumes, process_resumes};
use crate::bridge::known::{test_id, WindowFacts};
use std::cell::{Cell, RefCell};
use std::collections::HashSet;

const GB: u64 = 1024 * 1024 * 1024;

fn sv(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| x.to_string()).collect()
}

/// 監看名單：代號和 `entry` 同一套（由字推出），名字就是那串字
fn members(v: &[&str]) -> Vec<Member> {
    v.iter().map(|x| Member { id: test_id(x), label: x.to_string() }).collect()
}

fn entry(name: &str) -> KnownEntry {
    KnownEntry { id: Some(test_id(name)), name: name.into(), engine: "claude".into(), facts: WindowFacts { session: format!("s-{}", name.chars().map(|c| c as u32).sum::<u32>()), cwd: "D:/w".into(), asn_opened: true, perm: sv(&["--permission-mode", "auto"]), hidden: false }, seen: 0 }
}

/// 測試夥伴的對話編號（`entry` 由名字推出來的那一個）：下面 Fake 的各清單都照對話編號認人
fn sid(name: &str) -> String {
    entry(name).facts.session
}

/// 同名但是不同一位的夥伴（代號與對話編號都由 `tag` 推出，名字用 `name`）
fn twin(tag: &str, name: &str) -> KnownEntry {
    let mut e = entry(tag);
    e.name = name.to_string();
    e
}

struct Fake {
    now: Cell<u64>,
    logins: RefCell<Vec<Login>>,
    free: RefCell<Vec<Option<u64>>>,
    /// 這些對話編號的視窗還活著
    live: Vec<String>,
    launched: RefCell<Vec<String>>,
    /// 開這些對話編號時回失敗
    fail_launch: Vec<String>,
    /// 這些對話編號開出來之後一直沒上線
    never_appears: Vec<String>,
    states: RefCell<Vec<&'static str>>,
    running: Cell<usize>,
    peak: Cell<usize>,
    revealed: RefCell<Vec<String>>,
    reveal_ok: bool,
    released: RefCell<Vec<String>>,
    /// 這些對話編號的視窗程序還活著（命令列帶 --resume），只是 session 檔還沒寫出來
    starting: Vec<String>,
    /// 這些對話編號開出來時退回了系統終端（原生主控台）
    native: Vec<String>,
    /// 名單之外事先排掉的夥伴（正式環境由 after_mux 用 archived_skips 算好帶入）
    pre: Vec<Skipped>,
}

impl Fake {
    fn new() -> Fake {
        Fake { pre: vec![], now: Cell::new(1_000_000), logins: RefCell::new(vec![]), free: RefCell::new(vec![]), live: vec![], launched: RefCell::new(vec![]), fail_launch: vec![], never_appears: vec![], states: RefCell::new(vec![]), running: Cell::new(0), peak: Cell::new(0), revealed: RefCell::new(vec![]), reveal_ok: false, released: RefCell::new(vec![]), starting: vec![], native: vec![] }
    }
}

/// 依序吐值，吐完一直回最後一個；沒有就回預設
fn next<T: Copy>(v: &RefCell<Vec<T>>, default: T) -> T {
    let mut g = v.borrow_mut();
    match g.len() {
        0 => default,
        1 => g[0],
        _ => g.remove(0),
    }
}

impl Deps for Fake {
    fn skipped_before(&self) -> Vec<Skipped> {
        self.pre.clone()
    }
    fn opened_native(&self, e: &KnownEntry) -> bool {
        self.native.contains(&e.facts.session)
    }
    fn now(&self) -> u64 {
        self.now.get()
    }
    fn sleep(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
    }
    fn free_bytes(&self) -> Option<u64> {
        next(&self.free, Some(8 * GB))
    }
    fn login(&self) -> Login {
        next(&self.logins, Login::In)
    }
    fn live(&self, e: &KnownEntry) -> bool {
        self.live.contains(&e.facts.session)
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        self.launched.borrow_mut().push(e.name.clone());
        if self.fail_launch.contains(&e.facts.session) {
            return Err(if e.facts.session == sid("別條路開的") { crate::launch::opening::BUSY.to_string() } else { "壞了".into() });
        }
        self.running.set(self.running.get() + 1);
        self.peak.set(self.peak.get().max(self.running.get()));
        Ok(())
    }
    fn appeared(&self, e: &KnownEntry) -> bool {
        let up = !self.never_appears.contains(&e.facts.session);
        if up {
            self.running.set(self.running.get().saturating_sub(1));
        }
        up
    }
    fn unclaim(&self, e: &KnownEntry) {
        self.released.borrow_mut().push(e.name.clone());
        release_for(e);
    }
    fn still_starting(&self, e: &KnownEntry) -> bool {
        self.starting.contains(&e.facts.session)
    }
    fn reveal(&self, e: &KnownEntry) -> bool {
        self.revealed.borrow_mut().push(e.name.clone());
        self.reveal_ok
    }
    fn report(&self, s: &Status) {
        self.states.borrow_mut().push(s.state);
    }
}

#[test]
fn 只有換了開機才接_而且只接_asn_開的() {
    let mut own = entry("自己開的");
    own.facts.asn_opened = false;
    let mut acp = entry("背景");
    acp.engine = "acp".into();
    let all = vec![entry("甲"), own, acp];
    let names = |v: Vec<KnownEntry>| v.into_iter().map(|e| e.name).collect::<Vec<_>>();
    let none = HashSet::new();
    assert_eq!(names(pick(all.clone(), Some(1), Some(100_000_000), true, false, &none)), ["甲"]);
    assert!(pick(all.clone(), Some(100_000_000), Some(100_000_001), true, false, &none).is_empty(), "同一次開機（只是重開 ASN）不接");
    assert!(pick(all.clone(), None, Some(100_000_000), true, false, &none).is_empty(), "舊檔不知道開機時間，不接");
    assert!(pick(all.clone(), Some(1), None, true, false, &none).is_empty(), "讀不到開機時間，不接");
    assert!(pick(all.clone(), Some(1), Some(100_000_000), false, false, &none).is_empty(), "設定關了不接");
    assert!(pick(all, Some(1), Some(100_000_000), true, true, &none).is_empty(), "使用者自己結束 ASN 之後才重開，不接");
}

#[test]
fn 關掉的與封存的視窗重開機後不接_沒關的照常接() {
    let mut k = crate::bridge::known::Known::default();
    for n in ["沒關", "關掉了", "封存了"] {
        k.touch(&test_id(n), n, "claude", 1000);
        k.set_facts(&test_id(n), WindowFacts { session: format!("s-{n}"), cwd: "D:/w".into(), asn_opened: true, perm: vec![], hidden: false });
    }
    let names = |v: Vec<KnownEntry>| v.into_iter().map(|e| e.name).collect::<Vec<_>>();
    let boots = (Some(1), Some(100_000_000));
    assert_eq!(names(pick(k.entries(), boots.0, boots.1, true, false, &k.archived_ids())).len(), 3, "都沒處理過：三個都接");
    // 本人關掉視窗：從認得的清單拿掉
    k.forget(&test_id("關掉了"));
    // 封存：視窗還開著、每輪名單都看得到，也不能被記回來
    k.set_archived([test_id("封存了")].into_iter().collect());
    k.touch(&test_id("封存了"), "封存了", "claude", 2000);
    k.touch(&test_id("沒關"), "沒關", "claude", 2000);
    assert_eq!(names(pick(k.entries(), boots.0, boots.1, true, false, &k.archived_ids())), ["沒關"]);
    // 就算清單裡還有封存的那一位（開機前存檔沒來得及更新），pick 自己也再擋一次
    let mut stale = vec![entry("沒關"), entry("封存了")];
    stale[1].facts.asn_opened = true;
    let archived: HashSet<PartnerId> = [test_id("封存了")].into_iter().collect();
    assert_eq!(names(pick(stale, boots.0, boots.1, true, false, &archived)), ["沒關"]);
}

#[test]
fn 別條路剛登記要開同一位_不重開_也不算失敗() {
    let mut f = Fake::new();
    f.fail_launch = vec![sid("別條路開的")];
    let st = run(vec![entry("別條路開的"), entry("乙")], &f);
    assert_eq!(st.resumed, ["乙"]);
    assert!(st.failed.is_empty(), "{:?}", st.failed);
    assert_eq!(st.total, 1, "別條路開的不算在這一輪");
}

#[test]
fn t1867_接回的視窗退回系統終端_結果裡列出名字_畫面才講得出來() {
    let mut f = Fake::new();
    f.native = vec![sid("乙")];
    let st = run(vec![entry("甲"), entry("乙")], &f);
    assert_eq!(st.resumed, ["甲", "乙"]);
    assert_eq!(st.native, ["乙"], "只有退回原生的那位；都在終端服務裡的不列");
    let json = serde_json::to_string(&st).unwrap();
    assert!(json.contains("\"native\":[\"乙\"]"), "{json}");
    let none = run(vec![entry("甲")], &Fake::new());
    assert!(none.native.is_empty() && !serde_json::to_string(&none).unwrap().contains("native"), "沒有退回就不多一個欄位");
}

#[test]
fn 開了卻沒看到上線_解除登記_上線了的不解除() {
    let mut f = Fake::new();
    f.never_appears = vec![sid("甲")];
    let st = run(vec![entry("甲"), entry("乙")], &f);
    assert_eq!(st.resumed, ["乙"]);
    assert_eq!(*f.released.borrow(), ["甲"], "只有沒上線的解除，本人之後手動喚醒才不會被擋");
}

#[test]
fn 等了九十秒沒上線_但程序還活著_不解除登記_同一位再登記仍被擋() {
    let mut f = Fake::new();
    f.never_appears = vec![sid("慢熱甲")];
    f.starting = vec![sid("慢熱甲")];
    let e = entry("慢熱甲");
    let who = crate::launch::opening::Opener::of(e.id.as_ref());
    assert!(crate::launch::opening::claim(&e.facts.session, who.clone()), "開窗時登記");
    let st = run(vec![e.clone()], &f);
    assert!(f.released.borrow().is_empty(), "程序還活著：保留登記，讓它自然到期");
    assert!(!crate::launch::opening::claim(&e.facts.session, crate::launch::opening::Opener::SessionOnly), "同一個對話編號再登記要被擋");
    assert!(!crate::launch::opening::claim("another-sid", who.clone()), "同一位（同一個代號）再登記要被擋");
    assert_eq!(st.failed.len(), 1, "照舊列為沒看到上線");
    crate::launch::opening::release(&e.facts.session, who);
}

#[test]
fn 等了九十秒沒上線_程序也沒了_照舊解除登記() {
    let mut f = Fake::new();
    f.never_appears = vec![sid("慢熱乙")];
    let e = entry("慢熱乙");
    let who = crate::launch::opening::Opener::of(e.id.as_ref());
    assert!(crate::launch::opening::claim(&e.facts.session, who.clone()));
    run(vec![e.clone()], &f);
    assert_eq!(*f.released.borrow(), ["慢熱乙"]);
    assert!(crate::launch::opening::claim(&e.facts.session, who.clone()), "解除後再登記得到");
    crate::launch::opening::release(&e.facts.session, who);
}

#[test]
fn 命令列接續這段對話才算已經開著() {
    let sid = "76c44a7f-d488-49f0-9d6c-d089a427b5ed";
    assert!(cmdline_resumes(&format!(r#""C:\x\claude.exe" --dangerously-skip-permissions --resume {sid} -n "甲""#), sid));
    assert!(cmdline_resumes(&format!("claude --resume={sid}"), sid));
    assert!(cmdline_resumes(&format!("claude -r {sid}"), sid));
    assert!(cmdline_resumes(&format!("claude --session-id {sid}"), sid));
    assert!(!cmdline_resumes(&format!("claude --resume {sid}x"), sid), "編號要逐字相同");
    assert!(!cmdline_resumes("claude --resume other-sid", sid));
    assert!(!cmdline_resumes(&format!("claude -n {sid}"), sid), "不是接續參數的值不算");
    assert!(!cmdline_resumes("claude --resume", sid));
    assert!(!cmdline_resumes(&format!("claude --resume {sid}"), ""), "沒有編號不比對");
}

#[test]
fn 程序表有活著的接續程序就算開著_查不到命令列或已結束就不算() {
    use super::super::switch::Proc;
    let sid = "76c44a7f-d488-49f0-9d6c-d089a427b5ed";
    let procs = vec![
        Proc { pid: 1, ppid: 0, name: "explorer.exe".into() },
        Proc { pid: 10, ppid: 1, name: "claude.exe".into() },
        Proc { pid: 20, ppid: 1, name: "node.exe".into() },
        Proc { pid: 30, ppid: 1, name: "powershell.exe".into() },
    ];
    let cmd = |p: u32| match p {
        10 => Some(format!("claude --resume {sid}")),
        20 => None,
        30 => Some(format!("powershell -c claude --resume {sid}")),
        _ => Some(format!("claude --resume {sid}")),
    };
    assert!(process_resumes(&procs, &|_| true, &cmd, sid));
    assert!(!process_resumes(&procs, &|p| p != 10, &cmd, sid), "pid 10 已結束，node 讀不到命令列，殼不算：退回只看 session 檔");
    assert!(!process_resumes(&procs, &|_| true, &|_| None, sid), "命令列都讀不到：不算（退回 session 檔的判斷）");
    assert!(!process_resumes(&procs[..1], &|_| true, &cmd, sid), "探索者之類不是 Claude 的程序不讀命令列");
}

#[test]
fn 終端服務中斷接回_封存的夥伴不接() {
    let known = vec![entry("甲"), entry("乙")];
    let archived: HashSet<PartnerId> = [test_id("乙")].into_iter().collect();
    let es = crash_entries(&members(&["甲", "乙"]), known, &archived);
    assert_eq!(es.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲"]);
}

/// #2479：中斷後要接回誰照代號挑；監看名單帶的名字只給存檔沒有的那種列用
#[test]
fn _2479_終端服務中斷接回照代號挑() {
    let one = |code: &str, label: &str| Member { id: test_id(code), label: label.into() };
    let codes = |list: &[KnownEntry]| list.iter().map(|e| e.id.clone().unwrap()).collect::<Vec<_>>();
    // 名單帶的字和存檔的不一樣：照代號找到那一列，開窗用存檔的名字
    let got = crash_entries(&[one("甲", "別的字")], vec![entry("甲")], &Default::default());
    assert_eq!(got, [entry("甲")]);
    // 顯示的字一樣但不是同一位：不拿別位的列，補一列沒有對話編號的
    let got = crash_entries(&[one("乙", "甲")], vec![entry("甲")], &Default::default());
    assert_eq!(codes(&got), [test_id("乙")]);
    assert!(got[0].facts.session.is_empty());
    // 同一位在名單上兩次只列一次，存檔沒有記到的也一樣
    assert_eq!(crash_entries(&members(&["丙", "丙"]), vec![], &Default::default()).len(), 1);
    // 顯示的字一樣的別位被封存，不牽連這一位；記成沒有重開的只有被封存的那位
    let archived: HashSet<PartnerId> = [test_id("乙")].into_iter().collect();
    let list = [one("乙", "甲"), one("甲", "甲")];
    assert_eq!(codes(&crash_entries(&list, vec![entry("甲")], &archived)), [test_id("甲")]);
    assert_eq!(archived_skips(&list, &archived).len(), 1);
}

/// 同一段對話在存檔裡有舊名與新名兩列（改名後舊名那一列還沒過期）
fn renamed_pair() -> Vec<KnownEntry> {
    let mut old = entry("舊名");
    let mut new = entry("新名");
    old.facts.session = "11111111-1111-4111-8111-111111111111".into();
    new.facts.session = old.facts.session.clone();
    old.seen = 1_000;
    new.seen = 2_000;
    vec![old, entry("別人"), new]
}

/// #2475：開機接回——同一個 session 只出一列、用最新那一列的名字（重開用的 -n 是現名）；順序照原本、沒有對話編號的不受影響
#[test]
fn _2475_開機接回_同一段對話只出一列_用最新那列的現名() {
    let got = pick(renamed_pair(), Some(1), Some(100_000_000), true, false, &Default::default());
    assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["別人", "新名"], "舊名那列不出");
    // 舊名那列比較新（不合理但要照規則：以最後看到的時間為準）
    let mut flipped = renamed_pair();
    flipped[0].seen = 9_000;
    let got = pick(flipped, Some(1), Some(100_000_000), true, false, &Default::default());
    assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["舊名", "別人"]);
    // 最新那列被封存：整段對話都不接（舊名那列不能漏網）
    let archived: HashSet<PartnerId> = [test_id("新名")].into_iter().collect();
    let got = pick(renamed_pair(), Some(1), Some(100_000_000), true, false, &archived);
    assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["別人"]);
}

/// #2475：終端服務中斷接回——名單帶的是舊那一列的代號，也用最新那列的現名；兩列的代號都在名單裡只接一次
#[test]
fn _2475_終端服務中斷接回_同一段對話只出一列_用現名() {
    let got = crash_entries(&members(&["舊名"]), renamed_pair(), &Default::default());
    assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新名"], "舊名換成現名");
    let got = crash_entries(&members(&["舊名", "別人", "新名"]), renamed_pair(), &Default::default());
    assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新名", "別人"], "同一段對話只出一列");
}

/// #2475 二審：另有手開視窗（不是 ASN 開的）接了同一段對話——不能搶走 ASN 開的那一列：
/// 開機接回要照樣接「甲」，終端服務接回也用「甲」重開，不用手開視窗的名字；手開視窗排前面、時間較晚或相同都一樣
#[test]
fn _2475_手開視窗接同一段對話_接回照樣用_asn_開的那一列() {
    let session = "22222222-2222-4222-8222-222222222222";
    for (hand_name, hand_seen) in [("A手開", 5_000u64), ("手開", 9_000), ("A手開", 1_000)] {
        let mut mine = entry("甲");
        mine.facts.session = session.into();
        mine.seen = 5_000;
        let mut hand = entry(hand_name);
        hand.facts.session = session.into();
        hand.facts.asn_opened = false;
        hand.seen = hand_seen;
        let known = vec![hand.clone(), mine.clone()];
        let got = pick(known.clone(), Some(1), Some(100_000_000), true, false, &Default::default());
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲"], "開機接回：{hand_name} 時間 {hand_seen}");
        let got = crash_entries(&members(&["甲"]), known, &Default::default());
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["甲"], "終端服務接回用甲重開：{hand_name} 時間 {hand_seen}");
    }
}

/// #2475 二審：同一段對話有兩列都是 ASN 開的、最後看到的時間相同（分不出哪個是現名）→ 照原本的做法，兩列都留
#[test]
fn _2475_同一段對話兩列時間相同_不去重() {
    let mut a = entry("甲");
    let mut b = entry("乙");
    b.facts.session = a.facts.session.clone();
    a.seen = 7;
    b.seen = 7;
    let got = pick(vec![a, b], Some(1), Some(100_000_000), true, false, &Default::default());
    assert_eq!(got.len(), 2);
}

/// #2475 二審：接線守門——開機接回與終端服務接回都經過去重，而且是「先篩 ASN 開的」再去重（拿掉任何一處要紅）
#[test]
fn 守門_接回的去重接線() {
    let src = include_str!("../auto_resume.rs").replace("\r\n", "\n");
    let pick_body = src.split("pub fn pick(").nth(1).unwrap().split("\n}\n").next().unwrap();
    let (opened, dedup) = (pick_body.find("let opened"), pick_body.find("latest_per_session(opened)"));
    assert!(matches!((opened, dedup), (Some(a), Some(b)) if a < b), "pick 要先篩 ASN 開的再去重：{pick_body}");
    let crash_body = src.split("pub fn crash_entries(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(crash_body.contains("newest_row_of_session(&known, e)"), "crash_entries 要取最新那列");
}

#[test]
fn 一次一個依序接回_都成功() {
    let f = Fake::new();
    let st = run(vec![entry("甲"), entry("乙"), entry("丙")], &f);
    assert_eq!(st.resumed, ["甲", "乙", "丙"]);
    assert!(st.failed.is_empty());
    assert_eq!((st.total, st.state), (3, "done"));
    assert_eq!(f.peak.get(), 1, "前一位上線才開下一位");
    assert_eq!(f.states.borrow().last(), Some(&"done"));
}

#[test]
fn 卡住或開不起來的算失敗_列出名字_下一位照接() {
    let mut f = Fake::new();
    f.never_appears = vec![sid("甲")];
    f.fail_launch = vec![sid("乙")];
    let st = run(vec![entry("甲"), entry("乙"), entry("丙")], &f);
    assert_eq!(st.resumed, ["丙"]);
    assert_eq!(st.failed.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["甲", "乙"]);
    assert_eq!(st.failed[0].reason, NOT_SEEN);
    assert!(st.failed[1].reason.contains("壞了"));
}

#[test]
fn 隱藏視窗沒上線_把它顯示出來並明講_沒顯示成功也要告訴本人怎麼辦() {
    let hidden = |n: &str| {
        let mut e = entry(n);
        e.facts.hidden = true;
        e
    };
    // 隱藏、沒上線、顯示成功
    let mut f = Fake::new();
    f.never_appears = vec![sid("甲"), sid("乙"), sid("丙")];
    f.reveal_ok = true;
    let st = run(vec![hidden("甲"), entry("乙")], &f);
    assert_eq!(*f.revealed.borrow(), ["甲"], "只有隱藏的才顯示，看得到的視窗不動");
    assert_eq!(st.failed[0].reason, NOT_SEEN_SHOWN);
    assert!(st.failed[0].reason.contains("已經把它的視窗顯示出來"));
    assert_eq!(st.failed[1].reason, NOT_SEEN);
    // 隱藏、沒上線、顯示不成功：訊息寫明怎麼辦（名單的「前台」），不能還叫人去一個到不了的視窗
    let mut f2 = Fake::new();
    f2.never_appears = vec![sid("丙")];
    f2.reveal_ok = false;
    let st2 = run(vec![hidden("丙")], &f2);
    assert_eq!(*f2.revealed.borrow(), ["丙"]);
    assert_eq!(st2.failed[0].reason, NOT_SEEN_HIDDEN);
    assert!(st2.failed[0].reason.contains("前台"));
    // 隱藏但順利上線：不碰它
    let f3 = Fake::new();
    let st3 = run(vec![hidden("丁")], &f3);
    assert_eq!(st3.resumed, ["丁"]);
    assert!(f3.revealed.borrow().is_empty());
    // 開不起來：沒有視窗可顯示
    let mut f4 = Fake::new();
    f4.fail_launch = vec![sid("戊")];
    run(vec![hidden("戊")], &f4);
    assert!(f4.revealed.borrow().is_empty());
}

#[test]
fn 沒登入就全部停下_重新登入後才開始接() {
    let f = Fake::new();
    *f.logins.borrow_mut() = vec![Login::Out, Login::Out, Login::In];
    let before = f.now.get();
    let st = run(vec![entry("甲"), entry("乙")], &f);
    assert_eq!(st.resumed, ["甲", "乙"]);
    assert!(f.states.borrow().contains(&"waiting_login"));
    assert!(f.now.get() >= before + 2 * LOGIN_POLL_MS, "等過才開");
}

#[test]
fn 一直沒登入_一個都不開_十二小時後全部列失敗() {
    let f = Fake::new();
    *f.logins.borrow_mut() = vec![Login::Out];
    let st = run(vec![entry("甲"), entry("乙")], &f);
    assert!(f.launched.borrow().is_empty(), "沒登入不開任何視窗");
    assert_eq!(st.failed.len(), 2);
    assert_eq!(st.failed[0].reason, NO_LOGIN);
}

#[test]
fn 問不出登入狀態不擋() {
    let f = Fake::new();
    *f.logins.borrow_mut() = vec![Login::Unknown];
    assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
}

#[test]
fn 空記憶體低就暫停_恢復才繼續_讀不到不擋() {
    let f = Fake::new();
    *f.free.borrow_mut() = vec![Some(GB), Some(GB), Some(8 * GB)];
    assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
    assert!(f.states.borrow().contains(&"paused_memory"));
    let f = Fake::new();
    *f.free.borrow_mut() = vec![None];
    assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
    let f = Fake::new();
    *f.free.borrow_mut() = vec![Some(GB)];
    let st = run(vec![entry("甲")], &f);
    assert!(f.launched.borrow().is_empty());
    assert_eq!(st.failed[0].reason, NO_MEMORY);
}

#[test]
fn 暫停記憶體時登入失效_兩件都要過才開() {
    let f = Fake::new();
    *f.free.borrow_mut() = vec![Some(GB), Some(8 * GB)];
    *f.logins.borrow_mut() = vec![Login::In, Login::Out, Login::In];
    assert_eq!(run(vec![entry("甲")], &f).resumed, ["甲"]);
    let s = f.states.borrow();
    assert!(s.contains(&"paused_memory") && s.contains(&"waiting_login"), "{s:?}");
}

#[test]
fn 已經開著的不重開_也不算接回() {
    let mut f = Fake::new();
    f.live = vec![sid("甲")];
    let st = run(vec![entry("甲"), entry("乙")], &f);
    assert_eq!(*f.launched.borrow(), ["乙"]);
    assert_eq!(st.resumed, ["乙"]);
    assert_eq!(st.total, 1);
}

/// 名字根治 S3（紅燈測試）：兩位夥伴同名、不同一位（代號與對話編號都不同）。
/// 其中一位的視窗開著，不代表另一位也開著：只有「這一位自己那段對話」開著才算已經開著，另一位照常接回。
/// 舊寫法（`live(name, session)` 把同名視窗算進去）會把第二位誤判成「已經開著」而不接回；
/// 同名撞名由開窗前的撞名檢查負責（`start_resumed_window`），不在這一層用名字猜
#[test]
fn 同名的兩位夥伴_一位開著_只認對話編號_另一位照常接回() {
    let (a, b) = (twin("甲一", "同名"), twin("甲二", "同名"));
    assert_eq!(a.name, b.name);
    assert_ne!(a.facts.session, b.facts.session);
    let mut f = Fake::new();
    f.live = vec![a.facts.session.clone()];
    // 開著的那位被跳過並記成「已經開著」，另一位（同名）不受影響、照常接回
    let st = run(vec![a.clone(), b.clone()], &f);
    assert_eq!(f.launched.borrow().len(), 1, "只有沒開著的那位被開");
    assert_eq!(st.resumed.len(), 1, "{st:?}");
    assert_eq!(st.skipped.len(), 1, "開著的那位記成沒有重開");
    assert_eq!((st.total, st.failed.len()), (1, 0));
    // 反過來：開著的是 b，a 照常接回（誰先誰後都不影響，認的是對話編號）
    let mut g = Fake::new();
    g.live = vec![b.facts.session.clone()];
    let st = run(vec![a.clone(), b.clone()], &g);
    assert_eq!((g.launched.borrow().len(), st.resumed.len(), st.skipped.len()), (1, 1, 1));
}

/// 「正在開」登記照代號：同名的兩位各自登記不互擋；解除一位也不動另一位（舊寫法用名字當鍵，後一位會被前一位擋掉）
#[test]
fn 同名的兩位夥伴_正在開登記照代號_互不影響() {
    use crate::launch::opening::{claim, release, Opener};
    let (a, b) = (twin("乙一", "同名登記"), twin("乙二", "同名登記"));
    let (wa, wb) = (Opener::of(a.id.as_ref()), Opener::of(b.id.as_ref()));
    assert!(claim(&a.facts.session, wa.clone()));
    assert!(claim(&b.facts.session, wb.clone()), "同名但不同一位：不被擋");
    release_for(&a);
    assert!(claim(&a.facts.session, wa.clone()), "解除的是 a 自己那一把");
    assert!(!claim(&b.facts.session, wb.clone()), "b 的登記沒被 a 的解除動到");
    release(&a.facts.session, wa);
    release(&b.facts.session, wb);
}

#[test]
fn pi_壞編號_壞名字_超過上限都列失敗_不無聲略過() {
    let f = Fake::new();
    let mut pi = entry("派");
    pi.engine = "pi".into();
    let mut no_sid = entry("沒編號");
    no_sid.facts.session = String::new();
    let mut bad = entry("-壞");
    bad.facts.session = "s1".into();
    let st = run(vec![pi, no_sid, bad], &f);
    assert!(f.launched.borrow().is_empty());
    assert_eq!(st.failed.len(), 3);
    let f = Fake::new();
    let many: Vec<KnownEntry> = (0..MAX_ENTRIES + 2).map(|i| entry(&format!("p{i}"))).collect();
    let st = run(many, &f);
    assert_eq!(st.resumed.len(), MAX_ENTRIES);
    assert_eq!(st.failed.len(), 2);
}

/// #2498 Q1：存檔名不合規則、視窗已經關了：維持不接回，失敗原因要講使用者能做的事（到電腦前自己接回再改名），不放名字原文
#[test]
fn _2498_存檔名不合規則_開機接回列失敗_講到電腦前自己接回再改名() {
    let f = Fake::new();
    let mut bad = entry("含 空格");
    bad.facts.session = SID_2493.into();
    let st = run(vec![bad], &f);
    assert!(f.launched.borrow().is_empty(), "不開任何視窗");
    assert_eq!(st.failed.len(), 1);
    let why = &st.failed[0].reason;
    assert_eq!(why, super::super::resume_name::CLOSED_NAME_RULE_TEXT);
    assert!(why.contains("那台電腦") && why.contains("/rename") && !why.contains("含 空格"), "{why}");
}

#[test]
fn 權限旗標只留認得的() {
    assert_eq!(perm_args_from_cmdline(r#""C:\claude.exe" --dangerously-skip-permissions -n 擁有者 --resume abc"#), [BYPASS_FLAG]);
    assert_eq!(perm_args_from_cmdline("claude --permission-mode auto -n x"), [MODE_FLAG, "auto"]);
    assert_eq!(perm_args_from_cmdline("claude --permission-mode=plan"), [MODE_FLAG, "plan"]);
    assert!(perm_args_from_cmdline("claude --permission-mode 亂寫 -n x").is_empty());
    assert!(perm_args_from_cmdline("claude -n x --settings a.json").is_empty(), "其他參數不留");
}

/// 測這些參數的拼法：空的 projects 資料夾＝讀不到對話檔，名字照存檔、照舊帶 -n（名字的判斷另有 launch/resume_name.rs 與 `_2493_` 測試）
fn ra(command: &str, profile: &[String], session: &str, perm: &[String]) -> Result<Vec<String>, String> {
    let d = tempfile::tempdir().unwrap();
    resumed_args(command, profile, session, perm, Some(d.path()), "D:/w", "甲").map(|(a, _)| a)
}

#[test]
fn 接回參數_拿掉現在的權限_換上原本的_最前面是對話編號() {
    let profile = sv(&["--dangerously-skip-permissions", "-n", "甲", "--remote-control", "甲"]);
    assert_eq!(ra("claude.exe", &profile, "s1", &sv(&["--permission-mode", "auto"])).unwrap(), sv(&["--resume", "s1", "-n", "甲", "--remote-control", "甲", "--permission-mode", "auto"]));
    assert_eq!(ra("claude", &sv(&["--permission-mode", "plan", "-n", "甲"]), "s1", &sv(&[BYPASS_FLAG])).unwrap(), sv(&["--resume", "s1", "-n", "甲", BYPASS_FLAG]));
    assert_eq!(ra("claude", &sv(&[BYPASS_FLAG, "-n", "甲"]), "s1", &[]).unwrap(), sv(&["--resume", "s1", "-n", "甲"]), "原本是一般權限，不因為 profile 變成略過權限");
}

#[test]
fn 接回參數_存檔裡不認得的權限與壞編號進不了啟動參數() {
    assert_eq!(ra("claude", &[], "s1", &sv(&["--settings", "x.json", "--permission-mode", "亂寫"])).unwrap(), sv(&["--resume", "s1"]));
    assert!(ra("claude", &[], "a b;rm", &[]).is_err());
    assert!(ra("cmd.exe", &[], "s1", &[]).is_err(), "包裝指令不猜");
    assert!(ra("claude", &sv(&["--resume", "x"]), "s1", &[]).is_err());
    assert!(ra("claude", &sv(&["--session-id=x"]), "s1", &[]).is_err());
}

#[test]
fn 沒有工作資料夾_結束時不在目前目錄留記號() {
    let stray = std::env::current_dir().unwrap().join(QUIT_MARK);
    let before = stray.exists();
    note_user_quit(Path::new(""));
    assert_eq!(stray.exists(), before, "不能寫到目前目錄");
}

// ---- #2493：接回時對話名字不能被存檔的舊名蓋掉（冷啟動：沒有任何活程序，存檔只有一列舊名，對話檔最後一筆標題是新名）----

const SID_2493: &str = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

/// (暫存資料夾, 工作資料夾, projects 資料夾, 啟動設定)：啟動設定是預設的 claude profile（`-n {name} --remote-control {name}`）
fn cold(titles: &[&str]) -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf, crate::launch::config::LaunchConfig) {
    use crate::launch::profiles::{LaunchMode, Profile};
    let base = tempfile::tempdir().unwrap();
    let cwd = base.path().join("工作");
    std::fs::create_dir_all(&cwd).unwrap();
    let projects = base.path().join("projects");
    if !titles.is_empty() {
        let d = projects.join(crate::launch::resume::project_dir_name(&cwd.to_string_lossy()));
        std::fs::create_dir_all(&d).unwrap();
        let mut text = String::from("{\"type\":\"user\",\"message\":\"hi\"}\n");
        for t in titles {
            text.push_str(&format!("{{\"type\":\"custom-title\",\"customTitle\":\"{t}\",\"sessionId\":\"{SID_2493}\"}}\n"));
        }
        std::fs::write(d.join(format!("{SID_2493}.jsonl")), text).unwrap();
    }
    let mut profiles = std::collections::HashMap::new();
    profiles.insert("claude".to_string(), Profile { label: "Claude".into(), command: "claude".into(), args: sv(&[BYPASS_FLAG, "-n", "{name}", "--remote-control", "{name}"]), engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    let config = crate::launch::config::LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&cwd.to_string_lossy()).unwrap()], max_per_hour: 6 };
    (base, cwd, projects, config)
}

/// 存檔裡只有「舊名」一列（沒有新名那一列）
fn stale_entry(cwd: &Path) -> KnownEntry {
    let mut e = entry("舊名");
    e.facts.session = SID_2493.into();
    e.facts.cwd = cwd.to_string_lossy().into_owned();
    e.seen = 1_000;
    e
}

fn plan_of(e: &KnownEntry, projects: &Path, config: &crate::launch::config::LaunchConfig) -> crate::launch::local::ResumedPlan {
    crate::launch::local::plan_resumed_window(config, Some(projects), &e.name, &e.facts.cwd, &e.facts.session, &e.facts.perm).unwrap()
}

fn assert_named_new(plan: &crate::launch::local::ResumedPlan) {
    let a = &plan.args;
    assert!(!a.iter().any(|x| x == "-n" || x == "--name"), "對話有名字，接回不帶 -n：{a:?}");
    assert!(!a.iter().any(|x| x == "舊名"), "舊名不能出現在任何參數：{a:?}");
    assert!(a.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "新名"), "遙控名稱用現名：{a:?}");
    assert!(a.windows(2).any(|w| w[0] == "--resume" && w[1] == SID_2493), "{a:?}");
    assert_eq!(plan.rn.name, "新名", "視窗標題、登記、等上線都用這個名字");
}

#[test]
fn _2493_開機接回_冷啟動_存檔只有舊名_不帶n_遙控與視窗名用現名() {
    let (_b, cwd, projects, config) = cold(&["舊名", "新名"]);
    let got = pick(vec![stale_entry(&cwd)], Some(1), Some(100_000_000), true, false, &Default::default());
    assert_eq!(got.len(), 1);
    assert_named_new(&plan_of(&got[0], &projects, &config));
}

#[test]
fn _2493_終端服務中斷接回_冷啟動_名單與存檔都是舊名_不帶n_遙控與視窗名用現名() {
    let (_b, cwd, projects, config) = cold(&["舊名", "新名"]);
    let got = crash_entries(&members(&["舊名"]), vec![stale_entry(&cwd)], &Default::default());
    assert_eq!(got.len(), 1);
    assert_named_new(&plan_of(&got[0], &projects, &config));
}

#[test]
fn _2493_對話沒有名字_照舊帶n用存檔名_讀不到對話檔也照舊() {
    // 對話檔在、沒有標題
    let (_b, cwd, projects, config) = cold(&[]);
    std::fs::create_dir_all(projects.join(crate::launch::resume::project_dir_name(&cwd.to_string_lossy()))).unwrap();
    std::fs::write(projects.join(crate::launch::resume::project_dir_name(&cwd.to_string_lossy())).join(format!("{SID_2493}.jsonl")), "{\"type\":\"user\",\"message\":\"hi\"}\n").unwrap();
    let e = stale_entry(&cwd);
    let plan = plan_of(&e, &projects, &config);
    assert!(plan.args.windows(2).any(|w| w[0] == "-n" && w[1] == "舊名"), "{:?}", plan.args);
    assert!(plan.args.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "舊名"), "{:?}", plan.args);
    assert_eq!(plan.rn.name, "舊名");
    // 根本沒有對話檔
    let (_b2, cwd2, projects2, config2) = cold(&[]);
    let plan = plan_of(&stale_entry(&cwd2), &projects2, &config2);
    assert!(plan.args.windows(2).any(|w| w[0] == "-n" && w[1] == "舊名"), "{:?}", plan.args);
    assert_eq!(plan.rn.name, "舊名");
}

/// 現名不合規則（含空格）：帶 -n 存檔名把對話名字改回來、--remote-control 用存檔名，參數裡沒有現名；拿掉這段（不帶 -n）會紅
#[test]
fn _2493_名字不合規則就不用_開機接回_現名不合規則_帶n存檔名() {
    let (_b, cwd, projects, config) = cold(&["舊名", "含 空格"]);
    let plan = plan_of(&stale_entry(&cwd), &projects, &config);
    let a = &plan.args;
    assert!(a.windows(2).any(|w| w[0] == "-n" && w[1] == "舊名"), "{a:?}");
    assert!(a.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "舊名"), "{a:?}");
    assert!(!a.iter().any(|x| x.contains("空格")), "{a:?}");
    assert_eq!(plan.rn.name, "舊名");
    // 存檔名也不合規則：不接回
    let mut bad = stale_entry(&cwd);
    bad.name = "含 空格".into();
    let err = crate::launch::local::plan_resumed_window(&config, Some(&projects), &bad.name, &bad.facts.cwd, &bad.facts.session, &bad.facts.perm).err().expect("不能接回");
    assert!(err.contains("不合 ASN 的命名規則") && !err.contains("含 空格"), "{err}");
    assert_eq!(err, super::super::resume_name::CLOSED_NAME_RULE_TEXT, "視窗已經關了：講到電腦前自己接回再改名（#2498 Q1）");
}

/// 開機接回同一類：存檔舊名、對話現名「新名」，另一段對話的活視窗正叫「新名」→ 開之前就擋下（白話原因），不開第二個
#[test]
fn _2493_開機接回_現名已被另一段對話的視窗用著_不開第二個() {
    let (_b, cwd, projects, config) = cold(&["舊名", "新名"]);
    let plan = plan_of(&stale_entry(&cwd), &projects, &config);
    let other = vec![("新名".to_string(), Some("別段對話".to_string()))];
    let err = super::super::resume_name::ensure_name_free(&other, &plan.rn.name, SID_2493).unwrap_err();
    assert!(err.contains("已經有另一個視窗叫「新名」"), "{err}");
    // 同一段對話自己的視窗不算撞名；別的名字也不算
    assert!(super::super::resume_name::ensure_name_free(&[("新名".to_string(), Some(SID_2493.to_string()))], &plan.rn.name, SID_2493).is_ok());
    assert!(super::super::resume_name::ensure_name_free(&[("舊名".to_string(), Some("別段對話".to_string()))], &plan.rn.name, SID_2493).is_ok());
}

/// 等上線以對話編號為準（接回後編號不變），不要求名字相同；編號不同、名字相同的不算。改回要求名字相同就會紅
#[test]
fn _2493_開機接回_等上線以對話編號為準_不要求名字相同() {
    // `live`＝活著的視窗的對話編號。對話自己的名字不合規則（含空格）時程序記錄回報的名字也不同，所以只認編號
    let sids = |v: &[&str]| -> Vec<String> { v.iter().map(|s| s.to_string()).collect() };
    assert!(appeared_in(&sids(&[SID_2493]), SID_2493), "編號相同就算上線，名字是什麼沒關係");
    assert!(!appeared_in(&sids(&["別段對話"]), SID_2493), "編號不同（就算名字相同）不算上線");
    assert!(!appeared_in(&[], SID_2493));
    assert!(!appeared_in(&sids(&[""]), ""), "沒有對話編號不比");
}

/// 記下開出來的視窗：照對話編號記實際用的名字與程序編號；同名的兩位互不覆蓋；沒記過就是存檔名
#[test]
fn _2493_開機接回_記下實際用的名字_照對話編號() {
    let l = Launched::default();
    let (a, b) = (twin("丙一", "同名"), twin("丙二", "同名"));
    assert_eq!((l.shown_as(&a), l.pid_of(&a)), ("同名".to_string(), None), "沒記過就是存檔名");
    l.record(&a.facts.session, "新名", 11);
    l.record(&b.facts.session, "另一個新名", 22);
    assert_eq!((l.shown_as(&a), l.pid_of(&a)), ("新名".to_string(), Some(11)));
    assert_eq!((l.shown_as(&b), l.pid_of(&b)), ("另一個新名".to_string(), Some(22)), "同名的另一位沒被蓋掉");
}

/// 沒上線解除「正在開」登記：登記用夥伴代號，解除也用同一個，名字換了也解得掉；
/// 用別的方式解除會留著登記、本人之後手動喚醒被擋
#[test]
fn _2493_開機接回_解除正在開登記照代號() {
    use crate::launch::opening::{claim, release, Opener};
    let sid = "dddddddd-4444-4444-8444-dddddddddddd";
    let mut e = entry("舊名");
    e.facts.session = sid.into();
    let who = Opener::of(e.id.as_ref());
    assert!(claim(sid, who.clone()), "開窗時用代號登記");
    assert!(!claim(sid, who.clone()), "登記中再登記要被擋");
    release_for(&e);
    assert!(claim(sid, who.clone()), "解除後再登記得到");
    release(sid, who);
    // 舊存檔的列沒有代號：只靠對話編號登記與解除
    let mut old = entry("沒代號");
    old.id = None;
    old.facts.session = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee".into();
    assert!(claim(&old.facts.session, Opener::of(old.id.as_ref())));
    release_for(&old);
    assert!(claim(&old.facts.session, Opener::of(old.id.as_ref())), "沒有代號也解得掉");
    release(&old.facts.session, Opener::SessionOnly);
}

// ---- #2498 Q4：開機接回的同名檢查要把「ASN 用的名字」算進去 ----

const SID_OTHER: &str = "cccccccc-3333-4333-8333-cccccccccccc";

/// 真的存一份 known-partners.json 再讀回來：對話 `sid` 最後合規的名字是 `good`（時間 100）
fn known_with(good: &str, sid: &str) -> (tempfile::TempDir, crate::bridge::known::Known) {
    let dir = tempfile::tempdir().unwrap();
    let mut k = crate::bridge::known::Known::default();
    k.touch(&test_id(good), good, "claude", 100);
    k.set_facts(&test_id(good), WindowFacts { session: sid.into(), cwd: "D:/w".into(), asn_opened: true, ..Default::default() });
    let f = dir.path().join(crate::bridge::known::KNOWN_FILE);
    k.save_if_dirty(&f, 200).unwrap();
    let back = crate::bridge::known::Known::load(&f, 200);
    (dir, back)
}

fn win(name: &str, sid: &str) -> Vec<(String, Option<String>)> {
    vec![(name.to_string(), Some(sid.to_string()))]
}

/// 開窗前的撞名檢查（`start_resumed_window` 內走的那一段，開機接回與終端服務中斷接回共用）：
/// 要用的名字被別段對話的活視窗占著嗎。名字根治 S3 之後，接回流程在這一步以前不再用名字判斷「已經開著」
fn name_blocked(live: &[(String, Option<String>)], name: &str, session: &str, show: bool, last_good: impl Fn(&str) -> Option<String>) -> bool {
    let seen = super::super::resume_name::live_seen_as(live.to_vec(), name, show, last_good);
    super::super::resume_name::name_held_by_other(&seen, name, session)
}

/// 活視窗現名不合規則、ASN 用的名字是「甲」：接回存檔名「甲」的夥伴，開窗前的撞名檢查要擋（拿掉 ASN 用的名字那段就紅）
#[test]
fn _2498_q4_現名不合規_asn_用的名字是甲_接回甲被撞名檢查擋下() {
    let (_d, k) = known_with("甲", SID_OTHER);
    let live = win("含 空格 的 名字", SID_OTHER);
    assert!(name_blocked(&live, "甲", SID_2493, true, |s| k.last_good_for(s)), "ASN 用的名字撞上了");
}

/// 開關關著：不算第二個名字，行為與只比現名相同（就算存檔有記錄也不看）
#[test]
fn _2498_q4_開關關著_只比現名_行為不變() {
    let (_d, k) = known_with("甲", SID_OTHER);
    let called = std::cell::Cell::new(false);
    let live = win("含 空格 的 名字", SID_OTHER);
    assert!(!name_blocked(&live, "甲", SID_2493, false, |s| {
        called.set(true);
        k.last_good_for(s)
    }));
    assert!(!called.get(), "開關關著連存檔都不查");
    // 正式值固定關著：真實環境的檢查走的就是這一條
    assert!(!crate::bridge::name_gate::display_effective());
}

/// 同一段對話自己的視窗不用 ASN 用的名字比（由對話編號的判斷擋，不算撞名）
#[test]
fn _2498_q4_同一段對話自己的視窗不算撞名() {
    let (_d, k) = known_with("甲", SID_2493);
    let live = win("含 空格 的 名字", SID_2493);
    assert!(!name_blocked(&live, "甲", SID_2493, true, |s| k.last_good_for(s)));
    // 但別段對話的同一個視窗就算
    assert!(name_blocked(&win("含 空格 的 名字", SID_2493), "甲", SID_OTHER, true, |s| k.last_good_for(s)));
}

/// 現名本身就是「甲」：別段對話的視窗照舊擋；開關開著關著都一樣。
/// 行為變化（名字根治 S3）：同一段對話自己的視窗不再用名字判「已經開著」，改由對話編號判斷（`already_live`），
/// 所以這裡自己那段對話的視窗不算撞名
#[test]
fn _2498_q4_現名就是甲_別段對話的視窗照舊擋() {
    for show in [false, true] {
        assert!(name_blocked(&win("甲", SID_OTHER), "甲", SID_2493, show, |_| None));
        assert!(!name_blocked(&win("甲", SID_2493), "甲", SID_2493, show, |_| None), "自己這段對話的視窗：由對話編號的判斷擋，不算撞名");
        assert!(!name_blocked(&win("乙", SID_OTHER), "甲", SID_2493, show, |_| None));
    }
}

/// 存檔讀不到、沒有記錄、視窗沒有對話編號：只比現名，不會讓接回失敗
#[test]
fn _2498_q4_存檔讀不到_只比現名() {
    let dir = tempfile::tempdir().unwrap();
    let missing = crate::bridge::known::Known::load(&dir.path().join("沒有這個檔"), 1);
    assert!(!name_blocked(&win("含 空格", SID_OTHER), "甲", SID_2493, true, |s| missing.last_good_for(s)));
    let bad = dir.path().join(crate::bridge::known::KNOWN_FILE);
    std::fs::write(&bad, "不是 json").unwrap();
    let broken = crate::bridge::known::Known::load(&bad, 1);
    assert!(!name_blocked(&win("含 空格", SID_OTHER), "甲", SID_2493, true, |s| broken.last_good_for(s)));
    assert!(!name_blocked(&[("含 空格".to_string(), None)], "甲", SID_2493, true, |_| Some("甲".to_string())), "沒有對話編號不猜");
}

/// 接線守門（名字根治 S3）：接回流程的「已經開著」與「等上線」都只認對話編號，不再有用名字比的函式；
/// 同名撞名交給 `start_resumed_window` 開窗前的撞名檢查（經 live_seen_as 換算 ASN 用的名字，開關問 name_gate 的出口）
#[test]
fn 守門_接回的已經開著與等上線只認對話編號() {
    let auto = crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs")).replace("\r\n", "\n");
    assert!(!auto.contains("fn name_live_in(") && !auto.contains("fn live_name(") && !auto.contains("name_gate::same"), "接回流程不准再用名字判斷已經開著");
    let rd = auto.split("impl Deps for RealDeps").nth(1).unwrap();
    let seg = |sig: &str| rd.split(sig).nth(1).unwrap_or_else(|| panic!("找不到 {sig}")).split("\n    fn ").next().unwrap().to_string();
    assert!(seg("fn live(").contains("already_live(") && seg("fn live(").contains("&e.facts.session"), "已經開著只看對話編號");
    assert!(seg("fn appeared(").contains("appeared_in(&live, &e.facts.session)"), "等上線只比對話編號");
    let f = auto.split("pub(crate) fn already_live(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(!f.contains("name"), "already_live 不看名字：{f}");
    // 撞名檢查仍在開窗前：start_resumed_window 內先問開關、換算，才查撞名
    let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs")).replace("\r\n", "\n");
    let start = local.split("pub fn start_resumed_window(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(start.contains("display_effective()") && start.contains("live_seen_as(") && start.contains("ensure_name_free("), "{start}");
}

/// 接線守門（拿掉任何一處呼叫要紅）：三條接回路都問 resume_name 出口，不再自己拿存檔名組 -n
#[test]
fn 守門_接回的名字只問出口() {
    let body = |src: &str, sig: &str| -> String { src.replace("\r\n", "\n").split(sig).nth(1).unwrap_or_else(|| panic!("找不到 {sig}")).split("\n}\n").next().unwrap().to_string() };
    let auto = crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs"));
    let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs"));
    let ops = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/partner_ops.rs"));
    let resumed_args = body(&auto, "pub fn resumed_args(");
    assert!(resumed_args.contains("resume_name(") && resumed_args.contains("resume_name_real("), "開機接回與終端服務中斷接回的參數要問出口");
    let start = body(&local, "pub fn start_resumed_window(");
    assert!(start.contains("plan_resumed_window(") && start.contains("opening::claim(session, opener.clone())") && start.contains("start_window(&used,"), "開窗要用出口回的名字，登記照代號與對話編號");
    assert!(body(&local, "pub(crate) fn plan_resumed_window(").contains("resumed_args("), "組參數走 resumed_args");
    let argv = body(&ops, "pub(crate) fn resume_argv(");
    assert!(argv.contains("resume_name("), "喚醒的參數要問出口");
    assert!(!ops.contains(".replace(\"{name}\""), "喚醒不能再自己把存檔名換進啟動設定的 {{name}}");
    // 現名再查一次有沒有別段對話的視窗在用（開窗前）、等上線比對話編號、RealDeps 的收尾都用實際名字
    let (i, j) = (start.find("ensure_name_free(").expect("開窗前要查現名"), start.find("opening::claim(").unwrap());
    assert!(i < j, "要先查現名有沒有人用，才登記、開窗");
    let wake = body(&ops, "fn resume(&self, op: &Op)");
    assert!(wake.contains("ensure_name_free(") && wake.contains("!= Some(sid)"), "喚醒：現名再查一次，等上線比對話編號");
    // 帶 -n 重開的四處入口都要先驗名字：換模型、換班（視窗現名）、改名（新名字）、接回（出口）；一律問名字出口 is_compliant
    let sw_all = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/switch.rs"));
    assert!(body(&sw_all, "pub(crate) fn run_with(").contains("is_compliant(&target.name)"), "換模型入口要驗視窗現名");
    assert!(body(&ops, "fn handover(&self, op: &Op, t: switch::Target)").contains("is_compliant(&t.name)"), "換班入口要驗視窗現名");
    assert!(body(&ops, "fn rename(&self, op: &Op, t: switch::Target)").contains("is_compliant(new)"), "改名入口要驗新名字");
    assert!(body(&sw_all, "pub(crate) fn rewrite_args_named(").contains("is_compliant(name)"), "重組參數的保險層");
    let rd = auto.split("impl Deps for RealDeps").nth(1).unwrap();
    let seg = |sig: &str| rd.split(sig).nth(1).unwrap().split("\n    fn ").next().unwrap().to_string();
    assert!(seg("fn unclaim(").contains("release_for(e)"), "解除登記照代號（與登記同一個）");
    assert!(seg("fn launch(").contains("self.launched.record(&e.facts.session, &used, pid)"), "要記下實際用的名字（照對話編號）");
    assert!(seg("fn appeared(").contains("appeared_in(&live, &e.facts.session)"), "等上線比對話編號");
    // 掃描範圍：只掃下面這三個檔的正式碼；在別的檔新增接回路，要自己把那個檔加進這份清單
    // 這三個檔不准自己用字面的 "-n" 組參數；拼 -n 的只有 switch.rs 的 rewrite_args_named 與 resume_name.rs
    for (f, src) in [("auto_resume.rs", &auto), ("local.rs", &local), ("partner_ops.rs", &ops)] {
        assert!(!src.contains("\"-n\""), "{f} 不准自己組 -n，要經 resume_name 出口");
    }
    // 兄弟副本：重組參數的出口會換掉舊的 --remote-control 值
    let sw = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/switch.rs"));
    assert!(body(&sw, "pub(crate) fn rewrite_args_named(").contains("\"--remote-control\""), "重組參數要更新 --remote-control 的值");
    // 出口只有這三處呼叫（新增接回路徑沒接出口就紅，要加請同步這份清單與 docs/唯一出口.md）
    let users = [("auto_resume.rs", auto.matches("resume_name::resume_name").count()), ("partner_ops.rs", ops.matches("resume_name::resume_name(").count())];
    assert_eq!(users, [("auto_resume.rs", 2), ("partner_ops.rs", 1)], "resume_name 的呼叫點變了");
}

#[test]
fn 使用者結束_asn_留記號_狀態檔壞了回空() {
    let d = tempfile::tempdir().unwrap();
    note_user_quit(d.path());
    assert!(d.path().join(QUIT_MARK).exists());
    assert!(read_status(d.path()).is_null());
    std::fs::write(d.path().join(STATUS_FILE), "壞").unwrap();
    assert!(read_status(d.path()).is_null());
}
