//! #2903 一審跟進：待編號的視窗向後台要到正式編號、整列換號之後，記在代號上的提醒要跟著搬；要號一輪第一筆失敗就停手；
//! 待編號不寫進「認得的夥伴」存檔。（遠端操作把待編號當「還沒對上號」的測試在 `partner_ops/tests/pending_pairing_2903.rs`）
//! 還原驗證：拿掉 `move_to_new_ids` 的 `rekey_reminders` → 提醒那支紅；拿掉 `claim_partners` 的 `break`（第一筆失敗）→ 停手那支紅；
//! 拿掉 `note_known_windows` 的 `is_unreported` 過濾 → 存檔那支紅。
use super::*;
use crate::partner::id::PartnerId;
use std::collections::VecDeque;

mod tails_8941;

const SID: &str = "sess-0001-aaaa";
const NEW_ID: &str = "p_8734aaaabbbbccccdddd";

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
}

impl Rig {
    /// `windows`＝幾個只有程序（沒有對話編號）的新視窗，名字 T-乙、T-丙…；夥伴同步後台照收
    fn new(windows: &[(u32, &str)]) -> Rig {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
        let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for (pid, name) in windows {
            put_session(sessions.path(), *pid, name, "idle", 500);
        }
        Rig { fr, work, sessions }
    }
    fn core(&self, now: u64) -> Core {
        let mut c = cfg(self.work.path(), self.sessions.path());
        c.report_asn_window = false;
        let relay = Arc::new(Relay::new(self.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        let mut core = Core::new(c, relay, Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), Arc::new(|p| p < 90_000), now);
        core.set_created(Arc::new(|p| Some(u64::from(p))));
        core.set_elevated_check(Arc::new(|_| false));
        core
    }
    fn script(&self, codes: &[u16]) {
        self.fr.st.lock().unwrap().claims.script = codes.iter().copied().collect::<VecDeque<_>>();
    }
    fn claim_posts(&self) -> usize {
        self.fr.st.lock().unwrap().claims.posts.len()
    }
    fn known_file(&self) -> String {
        std::fs::read_to_string(self.work.path().join(crate::bridge::known::KNOWN_FILE)).unwrap_or_default()
    }
}

fn only_id(core: &Core) -> PartnerId {
    assert_eq!(core.roster.len(), 1);
    core.roster[0].partner_id.clone().expect("有代號")
}

#[tokio::test]
async fn _2903_要到正式編號換號之後_登入失效_等你回答_群組寄送失敗_扣信通知都跟著新編號_舊編號不留() {
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.script(&[503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let temp = only_id(&core);
    assert_eq!(rig.claim_posts(), 1, "第一輪要號失敗，還是暫時編號");
    core.test_seed_reminders(&temp);
    assert_eq!(core.test_reminders_of(&temp), [true; 4], "前提：換號前四種提醒都記在暫時編號上");
    // 下一輪要到正式編號、整列換號
    core.refresh_roster(T0 + 10_000).await;
    let real = only_id(&core);
    assert_ne!(real, temp, "前提：換成後台給的編號了");
    assert_eq!(core.test_reminders_of(&real), [true; 4], "登入失效、等你回答、群組寄送失敗冷卻、扣信轉交紀錄都跟到新編號（不重講）");
    assert_eq!(core.test_reminders_of(&temp), [false; 4], "舊的暫時編號上不留（不漏講新編號、也不留殘）");
}

#[tokio::test]
async fn _2903_要號一輪第一筆失敗就停手_同一輪沒有第二次呼叫() {
    let rig = Rig::new(&[(5001, "T-乙"), (5002, "T-丙")]);
    rig.script(&[503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    assert_eq!(rig.claim_posts(), 1, "第一筆回 503，同一輪不再打第二筆");
    // 下一輪後台好了：兩筆都要到
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(rig.claim_posts(), 3);
    assert!(core.roster.iter().all(|w| w.partner_id.as_ref().is_some_and(|id| !core.directory_handle().is_pending(id))), "兩位都換成正式編號");
}

#[tokio::test]
async fn _2903_待編號的視窗不寫進認得的夥伴存檔_換成正式編號才寫() {
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.script(&[503, 503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    core.refresh_roster(T0 + 10_000).await;
    assert!(!rig.known_file().contains("T-乙"), "還在待編號：不記進認得的夥伴：{}", rig.known_file());
    core.refresh_roster(T0 + 20_000).await;
    let real = only_id(&core);
    assert!(rig.known_file().contains(&real.to_string()), "要到正式編號才記：{}", rig.known_file());
    let _ = SID;
}

fn moved_book(dir: &std::path::Path, from: &PartnerId) -> crate::bridge::usage_totals::Book {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let book = crate::bridge::usage_totals::load(dir).unwrap();
        if !book.windows.iter().any(|w| w.partner_id == *from) || std::time::Instant::now() > until {
            return book;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

fn usage_row(who: &PartnerId, sid: &str, input: u64, at: u64) -> crate::bridge::usage_totals::WindowUsage {
    let main = crate::usage::FileTokens { input, ..Default::default() };
    crate::bridge::usage_totals::WindowUsage { partner_id: who.clone(), session_id: sid.into(), main, sub: Default::default(), updated_at_ms: at, confirmed_at_ms: at }
}

#[tokio::test]
async fn _8734_換成正式編號後_用量合計_往來記錄_代寄的通知都跟到新編號() {
    use crate::bridge::corrlog::{self, CorrLog, Dir, Entry};
    use crate::bridge::usage_totals::{self, Book};
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.script(&[503]);
    let data = tempfile::tempdir().unwrap();
    let mut core = rig.core(T0);
    core.cfg.data_dir = Some(data.path().to_path_buf());
    core.refresh_roster(T0).await;
    let temp = only_id(&core);
    let other: PartnerId = PID_B.parse().unwrap();
    usage_totals::save(data.path(), &Book { windows: vec![usage_row(&temp, "s-before", 700, T0), usage_row(&temp, "s-now", 300, T0), usage_row(&other, "s-b", 50, T0)] }).unwrap();
    let corr = CorrLog::new(core.cfg.handoff_dir.clone());
    corr.append(&temp, "T-乙", &Entry { ts_ms: T0, dir: Dir::Received, from: "W/甲", to: "T-乙", id: "id-8734", body: "換號前收到的信", attachments: &[] }).unwrap();
    core.test_keep_notice_for(&temp);

    core.refresh_roster(T0 + 10_000).await;
    let real = only_id(&core);
    assert_ne!(real, temp, "前提：換成後台給的編號了");

    let book = moved_book(data.path(), &temp);
    assert_eq!(book.view(&real, "s-now", T0 + 10_000).map(|v| (v.total, v.before)), Some((1000, 700)), "之前的視窗也算在新編號：{book:?}");
    assert!(!book.windows.iter().any(|w| w.partner_id == temp), "舊編號不留：{book:?}");
    assert_eq!(book.view(&other, "s-b", T0 + 10_000).map(|v| v.total), Some(50), "別位不動");

    let moved = std::fs::read_to_string(corrlog::pid_file_of(&core.cfg.handoff_dir, &real.to_string())).unwrap();
    assert!(moved.starts_with(&corrlog::header_line(&real.to_string(), "T-乙")) && moved.contains("換號前收到的信"), "往來記錄搬到新編號的檔，檔頭換成新編號：{moved}");
    assert!(!corrlog::pid_file_of(&core.cfg.handoff_dir, &temp.to_string()).exists(), "舊編號的檔不留");

    assert_eq!(core.test_saved_notice_behalf(), vec![Some(real)], "還沒寄出的代寄通知改用新編號，存檔也是");
}

#[tokio::test]
async fn _5162_換成正式編號後_已結案的信的交付記錄也跟到新編號() {
    use crate::bridge::core::marks::{read_delivered, write_delivered, Delivered};
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.script(&[503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let temp = only_id(&core);
    let d = Delivered { target: "T-乙".into(), target_id: Some(temp.clone()), from_node: "W".into(), from_agent: "W-甲".into(), t0: T0 };
    write_delivered(rig.work.path(), "id-5162", &d).unwrap();
    core.refresh_roster(T0 + 10_000).await;
    let real = only_id(&core);
    assert_ne!(real, temp);
    assert_eq!(read_delivered(rig.work.path(), "id-5162"), Some(Delivered { target_id: Some(real), ..d }));
}

#[test]
fn _8734_新編號已經有往來記錄_兩份照時間排成一份() {
    use crate::bridge::corrlog::{self, CorrLog, Dir, Entry};
    let dir = tempfile::tempdir().unwrap();
    let corr = CorrLog::new(dir.path().to_path_buf());
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    let entry = |ts: u64, id: &'static str, body: &'static str| Entry { ts_ms: ts, dir: Dir::Received, from: "W/甲", to: "T-乙", id, body, attachments: &[] };
    corr.append(&new, "T-乙", &entry(T0, "id-1", "新編號比較早的一封")).unwrap();
    corr.append(&old, "T-乙", &entry(T0 + 60_000, "id-2", "舊編號的一封")).unwrap();
    corr.append(&new, "T-乙", &entry(T0 + 120_000, "id-3", "新編號最晚的一封")).unwrap();
    assert!(!corr.rekey(&old, &old, "T-乙", T0).unwrap(), "同一個編號不動");
    assert!(corrlog::pid_file_of(dir.path(), PID_B).exists(), "同一個編號：檔還在");
    assert!(corr.rekey(&old, &new, "T-乙新", T0 + 180_000).unwrap());
    let text = std::fs::read_to_string(corrlog::pid_file_of(dir.path(), NEW_ID)).unwrap();
    let at = |s: &str| text.find(s).unwrap_or_else(|| panic!("{s} 不在：{text}"));
    assert!(at("新編號比較早的一封") < at("舊編號的一封") && at("舊編號的一封") < at("新編號最晚的一封"), "{text}");
    assert!(text.starts_with(&corrlog::header_line(NEW_ID, "T-乙新")) && text.matches(corrlog::HEADER_PREFIX).count() == 1, "{text}");
    assert!(!corrlog::pid_file_of(dir.path(), PID_B).exists());
    assert!(!corr.rekey(&old, &new, "T-乙新", T0 + 240_000).unwrap(), "沒有舊檔就什麼都不做");
}

#[test]
fn _8734_新編號已經有同一個視窗的用量_各欄取較大_確認時間取新的() {
    use crate::bridge::usage_totals::{self, Book};
    let dir = tempfile::tempdir().unwrap();
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    let mut later = usage_row(&new, "s-1", 400, T0 + 30_000);
    later.main.output = 80;
    later.sub.input = 30;
    let mut earlier = usage_row(&old, "s-1", 900, T0);
    earlier.sub = crate::usage::FileTokens { input: 20, output: 60, ..Default::default() };
    usage_totals::save(dir.path(), &Book { windows: vec![earlier, later, usage_row(&old, "s-0", 100, T0)] }).unwrap();
    assert!(usage_totals::rekey(dir.path(), &old, &new).unwrap());
    let book = usage_totals::load(dir.path()).unwrap();
    assert_eq!(book.windows.len(), 2, "{book:?}");
    let s1 = book.find(&new, "s-1").unwrap();
    assert_eq!((s1.main.input, s1.main.output, s1.confirmed_at_ms), (900, 80, T0 + 30_000), "{book:?}");
    assert_eq!((s1.sub.input, s1.sub.output), (30, 60), "子代理的用量也是各欄取較大：{book:?}");
    assert_eq!(book.view(&new, "s-1", T0 + 30_000).map(|v| v.before), Some(100), "之前的視窗也算在新編號");
    assert!(!usage_totals::rekey(dir.path(), &old, &new).unwrap(), "舊編號沒有帳就不動");
}

#[tokio::test]
async fn _8734_告知信記在暫時編號_換號後跟到新編號_存檔重開也是() {
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.script(&[503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let temp = only_id(&core);
    core.test_tell_only(&uid(5), &temp);
    core.refresh_roster(T0 + 10_000).await;
    let real = only_id(&core);
    assert_ne!(real, temp, "前提：換成後台給的編號了");
    assert_eq!(core.test_told_to(&uid(5)), Some(Some(real.clone())), "視窗回這封告知信時，認得出是新編號的那位在回");
    let again = rig.core(T0 + 20_000);
    assert_eq!(again.test_told_to(&uid(5)), Some(Some(real)), "存檔裡也是新編號，重開後照樣認得");
}

#[test]
fn _8734_換號時用量帳本正被巡檢拿著_收發室照樣往下走_放開後才搬() {
    use crate::bridge::usage_totals::{self, Book};
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.script(&[503]);
    let data = tempfile::tempdir().unwrap();
    let mut core = rig.core(T0);
    core.cfg.data_dir = Some(data.path().to_path_buf());
    rt.block_on(core.refresh_roster(T0));
    let temp = only_id(&core);
    usage_totals::save(data.path(), &Book { windows: vec![usage_row(&temp, "s-now", 300, T0)] }).unwrap();
    let held = usage_totals::hold_book_for_test();
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        rt.block_on(core.refresh_roster(T0 + 10_000));
        let _ = tx.send(only_id(&core));
        core
    });
    let real = rx.recv_timeout(std::time::Duration::from_secs(10)).expect("帳本被拿著時，換號那一輪不等它");
    assert_ne!(real, temp, "前提：換成後台給的編號了");
    drop(held);
    let book = moved_book(data.path(), &temp);
    assert!(book.find(&real, "s-now").is_some() && !book.windows.iter().any(|w| w.partner_id == temp), "放開之後用量搬到新編號：{book:?}");
    drop(worker.join().unwrap());
}

#[test]
fn _8734_兩個往來記錄同時寫_換號不會弄丟舊編號的記錄() {
    use crate::bridge::corrlog::{self, CorrLog, Dir, Entry};
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    let mut lost = 0;
    for round in 0..300u64 {
        let dir = tempfile::tempdir().unwrap();
        let (mail, ops) = (CorrLog::new(dir.path().to_path_buf()), std::sync::Arc::new(CorrLog::new(dir.path().to_path_buf())));
        for i in 0..50 {
            mail.append(&old, "T-乙", &Entry { ts_ms: T0 + i, dir: Dir::Received, from: "W/甲", to: "T-乙", id: "id-old", body: "舊編號的信", attachments: &[] }).unwrap();
        }
        let go = std::sync::Arc::new(std::sync::Barrier::new(2));
        let (ops2, go2, new2) = (ops.clone(), go.clone(), new.clone());
        let writer = std::thread::spawn(move || {
            go2.wait();
            std::thread::sleep(std::time::Duration::from_micros(round % 4 * 250));
            ops2.append(&new2, "T-乙", &Entry { ts_ms: T0 + 1_000, dir: Dir::Op, from: "W/甲", to: "T-乙", id: "id-new", body: "新編號的一筆", attachments: &[] }).unwrap();
        });
        go.wait();
        mail.rekey(&old, &new, "T-乙", T0 + 2_000).unwrap();
        writer.join().unwrap();
        let text = std::fs::read_to_string(corrlog::pid_file_of(dir.path(), NEW_ID)).unwrap_or_default();
        if text.matches("舊編號的信").count() != 50 || !text.contains("新編號的一筆") {
            lost += 1;
        }
    }
    assert_eq!(lost, 0, "300 次裡有 {lost} 次少掉舊記錄或新的那一筆");
}

#[test]
fn _8734_合併後超過上限_留下最近的_其餘進封存() {
    use crate::bridge::corrlog::{self, CorrLog, Dir, Entry, MAX_ENTRIES};
    let dir = tempfile::tempdir().unwrap();
    let corr = CorrLog::new(dir.path().to_path_buf());
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    let bodies: Vec<String> = (0..250).map(|i| format!("第{i:03}封")).collect();
    for (i, body) in bodies.iter().enumerate() {
        let who = if i % 2 == 0 { &old } else { &new };
        corr.append(who, "T-乙", &Entry { ts_ms: T0 + i as u64 * 1_000, dir: Dir::Received, from: "W/甲", to: "T-乙", id: "id", body, attachments: &[] }).unwrap();
    }
    assert!(corr.rekey(&old, &new, "T-乙", T0 + 300_000).unwrap());
    let text = std::fs::read_to_string(corrlog::pid_file_of(dir.path(), NEW_ID)).unwrap();
    let kept = text.matches("▌").count();
    assert!(kept <= MAX_ENTRIES && text.contains("第249封") && !text.contains("第000封"), "活檔留最近的 {kept} 筆：{}", &text[..text.len().min(300)]);
    let archived: String = std::fs::read_dir(dir.path().join("archive")).unwrap().map(|e| std::fs::read_to_string(e.unwrap().path()).unwrap()).collect();
    assert!(archived.contains("第000封") && !archived.contains("第249封"), "最舊的進封存");
}
