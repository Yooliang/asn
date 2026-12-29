//! #2479：夥伴目錄接到橋上。名單上每個視窗帶電腦發的代號；回報給後台時帶著；後台併掉或不收的編號套回目錄。
use super::*;
use crate::partner::store::{OLD_SESSIONS_FILE, PARTNER_DIRECTORY_FILE};

const SID: &str = "sess-0001-aaaa";
const NEW: &str = "p_ffeeddccbbaa99887766";

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
}

impl Rig {
    /// 一個叫 T-乙 的 Claude 視窗；`answer`＝後台 partner_sync 回什麼（None＝後台沒這個動作）
    fn new(answer: Option<Value>) -> Rig {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = answer;
        let work = tempfile::tempdir().unwrap();
        let sessions = tempfile::tempdir().unwrap();
        put_session_with_id(sessions.path(), 5001, "T-乙", SID);
        Rig { fr, work, sessions }
    }

    /// 之前的版本留下的「對話編號 → 夥伴編號」
    fn seed(&self, id: &str) {
        let body = json!({ "version": 1, "sessions": { SID: { "partner_id": id, "seen": T0 } } });
        std::fs::write(self.work.path().join(OLD_SESSIONS_FILE), body.to_string()).unwrap();
    }

    fn core(&self, now: u64) -> Core {
        new_core(&self.fr, self.work.path(), self.sessions.path(), Arc::new(FakeSink::default()), now)
    }

    /// 最近一次夥伴同步送出的那幾筆：第 0 筆是那個 Claude 視窗，最後一筆是 ASN 自己
    fn posted(&self) -> Vec<Value> {
        let posts = self.fr.st.lock().unwrap().partner_posts.clone();
        posts.last().expect("送過夥伴同步")["windows"].as_array().unwrap().clone()
    }
}

/// 名單上那個 Claude 視窗的代號
fn id_of(core: &Core) -> Option<String> {
    core.roster.first().and_then(|w| w.partner_id.as_ref().map(|id| id.to_string()))
}

fn ok() -> Option<Value> {
    Some(json!({"ok": true, "partners": []}))
}

#[tokio::test]
async fn 名單上每位都有電腦發的代號_回報帶著_asn_視窗也是() {
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let id = id_of(&core).expect("有代號");
    assert!(crate::relay::valid_partner_id(&id));
    assert_eq!(rig.posted()[0], json!({"name": "T-乙", "engine": "claude", "session_id": SID, "partner_id": id}));
    let own = rig.posted()[1]["partner_id"].as_str().expect("ASN 視窗也帶代號").to_string();
    assert_ne!(own, id);
    for r in rig.fr.rosters() {
        assert!(!r.to_string().contains("partner_id"), "名單上傳不帶代號：{r}");
    }
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core), Some(id));
    assert_eq!(rig.posted()[1]["partner_id"], json!(own), "ASN 視窗每輪同一個");
}

#[tokio::test]
async fn 沒有任何可認鍵的視窗_代號不回報給後台() {
    let rig = Rig::new(ok());
    let bare = json!({"pid": 5001, "name": "T-乙", "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(rig.sessions.path().join("5001.json"), bare.to_string()).unwrap();
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    assert!(id_of(&core).is_some(), "本機照樣有代號");
    // #2727：沒有可認鍵的視窗整列不放進夥伴同步（只拿掉代號仍上報，後台會替它另發一個），只剩 ASN 自己
    assert_eq!(rig.posted().iter().map(|w| w["engine"].clone()).collect::<Vec<_>>(), vec![json!("asn")]);
    // 查得到程序建立時間就是有鍵：代號固定、回報帶著
    core.set_created(Arc::new(|pid| Some(u64::from(pid))));
    core.refresh_roster(T0 + 10_000).await;
    let id = id_of(&core).expect("有代號");
    assert_eq!(rig.posted()[0]["partner_id"], json!(id));
}

#[tokio::test]
async fn 後台不通也有代號_重建橋之後同一位_改名不換() {
    let rig = Rig::new(None);
    let first = {
        let mut core = rig.core(T0);
        core.refresh_roster(T0).await;
        id_of(&core).expect("不靠後台")
    };
    put_session_with_id(rig.sessions.path(), 5001, "T-新名", SID);
    let mut core = rig.core(T0 + 60_000);
    core.refresh_roster(T0 + 60_000).await;
    assert_eq!(core.roster[0].name, "T-新名", "前提：名單上已經是新名字");
    assert_eq!(id_of(&core), Some(first));
}

#[tokio::test]
async fn 舊版存下的編號接得上() {
    let rig = Rig::new(ok());
    rig.seed(PID_B);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    assert_eq!(id_of(&core).as_deref(), Some(PID_B));
}

#[tokio::test]
async fn 後台說併掉了_名單當輪換號_下一輪送新號_重開還是新號() {
    let rig = Rig::new(Some(json!({"ok": true, "partners": [{"name": "T-乙", "partner_id": NEW, "replaced": PID_B}]})));
    rig.seed(PID_B);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    assert_eq!(rig.posted()[0]["partner_id"], json!(PID_B), "前提：這一輪送的是舊號");
    assert_eq!(id_of(&core).as_deref(), Some(NEW));
    assert_eq!(core.log.count(&format!("rekeyed {PID_B} -> {NEW}")), 1);
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(rig.posted()[0]["partner_id"], json!(NEW));
    drop(core);
    let mut again = rig.core(T0 + 20_000);
    again.refresh_roster(T0 + 20_000).await;
    assert_eq!(id_of(&again).as_deref(), Some(NEW));
}

#[tokio::test]
async fn 後台不收的編號換一個新的() {
    let rig = Rig::new(Some(json!({"ok": true, "partners": [], "refused": [PID_B]})));
    rig.seed(PID_B);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let fresh = id_of(&core).expect("換了新的");
    assert_ne!(fresh, PID_B);
    // #2903：換出來的新號是暫時號，下一輪向後台要到正式編號之後才上報
    core.refresh_roster(T0 + 10_000).await;
    let real = id_of(&core).expect("要到了正式編號");
    assert_ne!(real, fresh);
    assert_eq!(rig.posted()[0]["partner_id"], json!(real));
}

#[tokio::test]
async fn 目錄檔暫時讀不到_沒有代號也不送_讀到了才有() {
    let rig = Rig::new(ok());
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::create_dir(&file).unwrap();
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    assert_eq!(id_of(&core), None);
    assert_eq!(rig.posted()[0], json!({"name": "T-乙", "engine": "claude", "session_id": SID}));
    assert_eq!(core.log.count("temporarily unreadable"), 1, "一直讀不到只記一次");
    std::fs::remove_dir(&file).unwrap();
    core.refresh_roster(T0 + 10_000).await;
    assert!(id_of(&core).is_some());
    assert!(file.is_file(), "存下來了");
}

#[tokio::test]
async fn 目錄壞檔不影響收發_記一行_換成好檔() {
    let rig = Rig::new(ok());
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::write(&file, "壞掉了{").unwrap();
    let mut core = rig.core(T0);
    assert_eq!(core.log.count("partner-directory.json unreadable"), 1);
    core.refresh_roster(T0).await;
    assert!(id_of(&core).is_some());
    assert!(serde_json::from_str::<Value>(&std::fs::read_to_string(&file).unwrap()).is_ok());
}

/// 接上遠端操作（喚醒要在開窗前把「對話屬於誰」交給橋）；回交待用的那一份
fn with_ops(core: &mut Core, rig: &Rig) -> Arc<crate::bridge::partner_ops::PartnerOps> {
    let ops = crate::bridge::partner_ops::PartnerOps::system(core.relay.clone(), core.log.clone(), rig.work.path().to_path_buf(), rig.work.path().join("handoff"), rig.sessions.path().to_path_buf(), core.cfg.status_dir.clone(), &core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
    core.set_partner_ops(ops.clone());
    ops
}

/// #2706：喚醒目錄沒有列的離線夥伴。開窗前交待寫的「這段對話是後台名冊上的那一位」，橋在認人之前寫進目錄，
/// 新視窗帶著這段對話出現，拿到的還是那一位的代號，不另發。還原驗證：拿掉橋每輪認人前的 `apply_inherits` → 這支變紅
#[tokio::test]
async fn _2706_喚醒後新視窗拿回同一代號() {
    let rig = Rig::new(ok());
    // 真實的時間順序：先登記繼承、視窗還沒出現的那一輪橋就把它寫進目錄，過幾輪視窗才帶著這段對話出現
    let window_file = rig.sessions.path().join("5001.json");
    let window = std::fs::read_to_string(&window_file).unwrap();
    std::fs::remove_file(&window_file).unwrap();
    let mut core = rig.core(T0);
    let ops = with_ops(&mut core, &rig);
    ops.put_back_inherit(SID.parse().unwrap(), PID_B.parse().unwrap());
    core.refresh_roster(T0).await;
    core.refresh_roster(T0 + 5_000).await;
    std::fs::write(&window_file, window).unwrap();
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core).as_deref(), Some(PID_B), "沒有繼承的話這裡會是另發的新代號");
    assert_eq!(rig.posted()[0]["partner_id"], json!(PID_B), "回報給後台的也是原本那一位");
    assert!(ops.take_inherits().is_empty(), "寫進去了就不留在待寫清單");
    // 重開橋（重新讀存檔）還是同一位：繼承有存下來
    drop(core);
    let mut again = rig.core(T0 + 60_000);
    again.refresh_roster(T0 + 60_000).await;
    assert_eq!(id_of(&again).as_deref(), Some(PID_B));
}

/// 這段對話本機已經記在別位名下：繼承不寫、視窗照舊認原本那一位，留一行事件，待寫清單清掉不重試
#[tokio::test]
async fn _2706_繼承被拒_對話記在別位名下_視窗照舊認原本那一位() {
    let rig = Rig::new(ok());
    rig.seed(PID_B);
    let mut core = rig.core(T0);
    let ops = with_ops(&mut core, &rig);
    ops.put_back_inherit(SID.parse().unwrap(), NEW.parse().unwrap());
    core.refresh_roster(T0).await;
    assert_eq!(id_of(&core).as_deref(), Some(PID_B), "絕不把別人的對話改掛給另一位");
    assert_eq!(core.log.count(&format!("inherit refused for {NEW}")), 1, "拒絕要留一行，不靜默");
    assert!(ops.take_inherits().is_empty(), "被拒絕的不留著重試");
}

/// 目錄存檔暫時讀不到：繼承留在待寫清單，讀到的那一輪才寫（先寫再被舊檔蓋掉會害同一位換號）
#[tokio::test]
async fn _2706_目錄存檔暫時讀不到_繼承留著_下一輪再寫() {
    let rig = Rig::new(ok());
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::create_dir(&file).unwrap();
    let mut core = rig.core(T0);
    let ops = with_ops(&mut core, &rig);
    ops.put_back_inherit(SID.parse().unwrap(), PID_B.parse().unwrap());
    core.refresh_roster(T0).await;
    assert_eq!(id_of(&core), None, "前提：存檔讀不到就沒有代號");
    std::fs::remove_dir(&file).unwrap();
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core).as_deref(), Some(PID_B), "讀到之後才寫進去，沒有另發代號");
}

/// asn#3070：換班登記還沒寫進目錄 ASN 就重啟（記憶體清單沒了）。橋接上時從檔案補回，新視窗認回原本那一位，
/// 接回名單記到新對話之後紀錄就刪。還原驗證：拿掉 `set_partner_ops` 的 `replay_handover_next` → 認回那句紅；
/// 拿掉 `note_known_windows` 的 `settle_handover_next` → 最後一句紅
#[tokio::test]
async fn _3070_重啟後從檔案補回換班登記_記到新對話就刪() {
    use crate::bridge::handover_next;
    let rig = Rig::new(ok());
    // 紀錄的期限看正式環境的真時鐘（和橋的假時鐘 T0 無關）
    let now = crate::heartbeat::now_ms();
    handover_next::note(rig.work.path(), &PID_B.parse().unwrap(), "sess-0000-old0", &SID.parse().unwrap(), now).unwrap();
    let window_file = rig.sessions.path().join("5001.json");
    let window = std::fs::read_to_string(&window_file).unwrap();
    std::fs::remove_file(&window_file).unwrap();
    let mut core = rig.core(T0);
    with_ops(&mut core, &rig);
    core.refresh_roster(T0).await;
    assert_eq!(handover_next::load(rig.work.path(), now).len(), 1, "新視窗還沒出現：紀錄留著");
    std::fs::write(&window_file, window).unwrap();
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core).as_deref(), Some(PID_B), "沒有補回登記的話這裡會是另發的新代號");
    assert!(handover_next::load(rig.work.path(), now).is_empty(), "接回名單記到新對話了");
}

mod stall_it;
mod rekey_it;
mod rekey_records_8734;
mod keyed_it;
mod bad_copy_it;
mod vet_it;
mod launch_it;
mod changed_it;

#[tokio::test]
async fn 名單同步帶用量列_沒有就不多欄位() {
    use crate::bridge::usage_totals::{set_published_for_test, WindowRow};
    let row = |sid: &str| WindowRow { session_id: sid.into(), new_tokens: 11, output_tokens: 22, cache_read_tokens: 33, sub_tokens: 4, compact: Some(2), age_s: 0, custom_config: None, compact_none: false };
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    let data = tempfile::tempdir().unwrap();
    core.cfg.data_dir = Some(data.path().to_path_buf());
    set_published_for_test(data.path(), T0, vec![row("sess-other-0000")]);
    core.refresh_roster(T0).await;
    let last = || rig.fr.st.lock().unwrap().partner_posts.last().cloned().expect("送過夥伴同步");
    assert!(last().get("usage").is_none(), "不是名單上的視窗，不帶");
    set_published_for_test(data.path(), T0, vec![row(SID), row("sess-other-0000")]);
    core.refresh_roster(T0 + 1).await;
    let u = last()["usage"].clone();
    assert_eq!(u, json!([{"session_id": SID, "new_tokens": 11, "output_tokens": 22, "cache_read_tokens": 33, "sub_tokens": 4, "compact": 2, "age_s": 0, "compact_limit": crate::bridge::compact::N_DEFAULT}]));
}

#[tokio::test]
async fn 隨夥伴同步帶用量_且用量變了不多送名單() {
    use crate::bridge::usage_totals::{set_published_for_test, WindowRow};
    let row = |out: u64| WindowRow { session_id: SID.into(), new_tokens: 1, output_tokens: out, cache_read_tokens: 0, sub_tokens: 0, compact: Some(0), age_s: 0, custom_config: None, compact_none: false };
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    let data = tempfile::tempdir().unwrap();
    core.cfg.data_dir = Some(data.path().to_path_buf());
    let last = || rig.fr.st.lock().unwrap().partner_posts.last().cloned().expect("送過夥伴同步");
    set_published_for_test(data.path(), T0, vec![row(1)]);
    core.refresh_roster(T0).await;
    assert!(last().get("usage").is_some(), "第一次要帶");
    core.refresh_roster(T0 + 1_000).await;
    assert!(last().get("usage").is_none(), "同一輪、不到 55 秒：不重送");
    set_published_for_test(data.path(), T0 + 2_000, vec![row(2)]);
    core.refresh_roster(T0 + 2_000).await;
    assert_eq!(last()["usage"][0]["output_tokens"], 2, "巡檢換了新一輪：送新的");
    core.refresh_roster(T0 + 2_000 + 56_000).await;
    assert!(last().get("usage").is_some(), "滿 55 秒：再送一次");
    // 只改用量內容：本機監看不會因此多送名單或夥伴同步
    let counts = || {
        let st = rig.fr.st.lock().unwrap();
        (st.rosters.len(), st.partner_posts.len())
    };
    let before = counts();
    set_published_for_test(data.path(), T0 + 70_000, vec![row(99)]);
    assert!(!core.watch_local(T0 + 70_000).await);
    assert_eq!(counts(), before, "只改用量內容不會多送名單或夥伴同步");
}

#[tokio::test]
async fn 無畫面版本送出的夥伴同步_有對話時用量不是空的_8605() {
    let rig = Rig::new(ok());
    let mut core = rig.core(T0);
    let data = tempfile::tempdir().unwrap();
    core.cfg.data_dir = Some(data.path().to_path_buf());
    core.refresh_roster(T0).await;
    let who: crate::partner::id::PartnerId = id_of(&core).expect("有代號").parse().unwrap();
    let root = tempfile::tempdir().unwrap();
    let line = r#"{"type":"assistant","timestamp":"2026-12-28T01:00:00.000Z","cwd":"/srv/work","requestId":"r_8605","message":{"id":"m_8605","model":"claude-sonnet-5-5","usage":{"input_tokens":7,"output_tokens":40,"cache_creation_input_tokens":3,"cache_read_input_tokens":900}}}"#;
    let file = root.path().join("projects").join("-srv-work").join(format!("{SID}.jsonl"));
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, format!("{line}\n")).unwrap();
    let rows = crate::bridge::usage_totals::refresh_all(data.path(), &[root.path().to_path_buf()], &Default::default(), &[(who, SID.to_string(), None)], T0 + 1);
    assert_eq!(rows.len(), 1, "掃得到這段對話的紀錄檔");
    crate::bridge::usage_totals::set_published_for_test(data.path(), T0 + 1, rows);
    core.refresh_roster(T0 + 2).await;
    let post = rig.fr.st.lock().unwrap().partner_posts.last().cloned().expect("送過夥伴同步");
    let usage = post.get("usage").and_then(Value::as_array).cloned().unwrap_or_default();
    assert_eq!(usage.len(), 1, "有對話時夥伴同步要帶用量，不能是空的：{post}");
    assert_eq!(usage[0]["session_id"], json!(SID));
    assert_eq!((usage[0]["new_tokens"].as_u64(), usage[0]["output_tokens"].as_u64(), usage[0]["cache_read_tokens"].as_u64()), (Some(10), Some(40), Some(900)));
}
