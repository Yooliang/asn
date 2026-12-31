//! #2903 補測試：①預留對話編號出現後，向後台要號的暫緩馬上解除；②換號時扣信通知的兩份轉交紀錄都搬到新編號。
//! 還原驗證：拿掉 `update_hold` 裡「對話編號出現就拿掉」（`!shown.contains(s)`）→ 暫緩解除那支紅；
//! 拿掉 `rekey_reminders` 的 `recent_forwards` 或 `held_open` 任一份 → 兩份轉交紀錄那支紅。
use super::*;
use crate::bridge::partner_ops::PartnerOps;
use crate::partner::id::{PartnerId, SessionId};
use std::collections::VecDeque;

const RESERVED: &str = "p_a1b2c3d4e5f60718293a";
const SESSION: &str = "11111111-2222-4333-8444-555555555555";
const MINE: &str = "T-新乙";
const OTHER: &str = "T-旁人";

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
}

impl Rig {
    fn new(windows: &[(u32, &str)]) -> Rig {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
        let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for (pid, name) in windows {
            put_session(sessions.path(), *pid, name, "idle", 500);
        }
        Rig { fr, work, sessions }
    }
    /// `armed`＝開窗前登記了「這段新對話是預留的編號」（和正式環境同一個入口）
    fn core(&self, now: u64, armed: bool) -> Core {
        let mut c = cfg(self.work.path(), self.sessions.path());
        c.report_asn_window = false;
        let relay = Arc::new(Relay::new(self.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        let mut core = Core::new(c, relay.clone(), Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), Arc::new(|p| p < 90_000), now);
        core.set_created(Arc::new(|p| Some(u64::from(p))));
        core.set_elevated_check(Arc::new(|_| false));
        if armed {
            let ops = PartnerOps::system(relay, core.log.clone(), self.work.path().to_path_buf(), self.work.path().join("handoff"), self.sessions.path().to_path_buf(), core.cfg.status_dir.clone(), &core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
            ops.note_launch_inherit(SESSION.parse::<SessionId>().unwrap(), &RESERVED.parse::<PartnerId>().unwrap());
            core.set_partner_ops(ops);
        }
        core
    }
    fn claim_posts(&self) -> usize {
        self.fr.st.lock().unwrap().claims.posts.len()
    }
}

/// 用視窗的程序編號找名單上的那一列（不拿名字找人）
fn id_of_pid(core: &Core, pid: u32) -> String {
    core.roster.iter().find(|w| w.pid == pid).and_then(|w| w.partner_id.as_ref()).map(|i| i.to_string()).unwrap_or_else(|| panic!("名單上要有程序 {pid} 而且有代號"))
}

#[tokio::test]
async fn _2903_暫緩中其他新視窗不要號_預留的對話編號一出現_暫緩當輪解除_其他視窗同一輪就要號() {
    let rig = Rig::new(&[(6001, MINE), (6002, OTHER)]);
    let mut core = rig.core(T0, true);
    // 第 1 輪：兩個新視窗都只有程序；開窗登記還在等 → 誰都不向後台要號
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(rig.claim_posts(), 0, "暫緩中：其他新視窗也不要號");
    core.refresh_roster(T0 + 6_000).await;
    assert_eq!(rig.claim_posts(), 0, "對話編號還沒出現：繼續暫緩");
    // 第 2 輪：預留的對話編號出現在預留的那個視窗上，其他視窗仍然沒有對話編號
    put_session_with_id(rig.sessions.path(), 6001, MINE, SESSION);
    core.refresh_roster(T0 + 11_000).await;
    assert_eq!(id_of_pid(&core, 6001), RESERVED, "預留的視窗認回預留編號");
    assert_eq!(rig.claim_posts(), 1, "暫緩同一輪解除：其他視窗當輪就向後台要號，而且只有它一個（預留的那位不要號）");
    assert_ne!(id_of_pid(&core, 6002), RESERVED);
    assert!(!core.directory_handle().is_pending(&id_of_pid(&core, 6002).parse().unwrap()), "其他視窗已換成正式編號");
    // 之後不再多要
    core.refresh_roster(T0 + 21_000).await;
    assert_eq!(rig.claim_posts(), 1);
}

#[tokio::test]
async fn _2903_沒有開窗登記時不暫緩_同一組視窗第一輪就要號() {
    let rig = Rig::new(&[(6001, MINE), (6002, OTHER)]);
    let mut core = rig.core(T0, false);
    core.refresh_roster(T0 + 1_000).await;
    assert_eq!(rig.claim_posts(), 2, "對照：沒有登記就沒有暫緩，兩個新視窗都當輪要號");
}

#[tokio::test]
async fn _2903_換號時扣信通知的兩份轉交紀錄_最近轉交與卡住中_都搬到新編號() {
    let rig = Rig::new(&[(5001, "T-乙")]);
    rig.fr.st.lock().unwrap().claims.script = [503u16].into_iter().collect::<VecDeque<_>>();
    let mut core = rig.core(T0, false);
    core.refresh_roster(T0).await;
    assert_eq!(core.roster.len(), 1);
    let temp = core.roster[0].partner_id.clone().expect("有代號");
    core.test_seed_forwards(&temp);
    assert_eq!(core.test_forwards_of(&temp), [true, true], "前提：換號前兩份紀錄都記在暫時編號上");
    // 下一輪要到正式編號、整列換號
    core.refresh_roster(T0 + 10_000).await;
    let real = core.roster[0].partner_id.clone().expect("有代號");
    assert_ne!(real, temp, "前提：換成後台給的編號了");
    assert_eq!(core.test_forwards_of(&real), [true, true], "最近轉交與卡住中兩份都跟到新編號");
    assert_eq!(core.test_forwards_of(&temp), [false, false], "舊的暫時編號上兩份都不留");
}

#[tokio::test]
async fn _8809_時間往回調_開窗沒成功的照樣兩分鐘後就不再擋別的視窗要號() {
    const H8: u64 = 8 * 3_600_000;
    let rig = Rig::new(&[(6001, MINE), (6002, OTHER)]);
    let mut core = rig.core(T0 + H8, true);
    core.refresh_roster(T0 + H8).await;
    core.clock_back(H8, T0);
    core.refresh_roster(T0 + 119_000).await;
    assert_eq!(rig.claim_posts(), 0);
    core.refresh_roster(T0 + 121_000).await;
    assert_eq!(rig.claim_posts(), 2);
}
