//! #2903 一審跟進：待編號的視窗向後台要到正式編號、整列換號之後，記在代號上的提醒要跟著搬；要號一輪第一筆失敗就停手；
//! 待編號不寫進「認得的夥伴」存檔。（遠端操作把待編號當「還沒對上號」的測試在 `partner_ops/tests/pending_pairing_2903.rs`）
//! 還原驗證：拿掉 `move_to_new_ids` 的 `rekey_reminders` → 提醒那支紅；拿掉 `claim_partners` 的 `break`（第一筆失敗）→ 停手那支紅；
//! 拿掉 `note_known_windows` 的 `is_unreported` 過濾 → 存檔那支紅。
use super::*;
use crate::partner::id::PartnerId;
use std::collections::VecDeque;

const SID: &str = "sess-0001-aaaa";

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
