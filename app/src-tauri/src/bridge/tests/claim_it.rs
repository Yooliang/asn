//! #2903：夥伴編號改由後台發。新視窗先拿本機暫時編號（待編號、不上報），向後台 `partner_claim` 要到正式編號才換號、才上報。
//! 這個檔也放假後台的 `partner_claim`（`ClaimFake`）：同一把要號鍵回同一個編號（取要號鍵前 20 字），和真後台一樣可以重送。
use super::*;
use crate::partner::store::PARTNER_DIRECTORY_FILE;
use std::collections::VecDeque;

const SID: &str = "sess-0001-aaaa";

/// 假後台的 `partner_claim`
#[derive(Default)]
pub(super) struct ClaimFake {
    /// 收到的每一次請求
    pub(super) posts: Vec<Value>,
    /// 接下來每次回應的狀態碼（先進先出；200＝正常）。用完照常回
    pub(super) script: VecDeque<u16>,
    /// 接下來每次回應固定給這個編號（先進先出；用完由要號鍵推出）
    ids: VecDeque<String>,
}

pub(super) fn answer(f: &mut ClaimFake, body: Value) -> (u16, Value) {
    f.posts.push(body.clone());
    let code = f.script.pop_front().unwrap_or(200);
    if code == 409 {
        return (code, json!({"error": "partner_cap", "used": 5, "cap": 5, "scope": "5/5"}));
    }
    if code != 200 {
        return (code, json!({"error": "x"}));
    }
    let key = body["claim_key"].as_str().unwrap_or("");
    if key.len() != 32 {
        return (400, json!({"error": "bad_request"}));
    }
    let id = f.ids.pop_front().unwrap_or_else(|| format!("p_{}", &key[..20]));
    (200, json!({"ok": true, "partner_id": id, "existing": false}))
}

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
}

impl Rig {
    /// 一個叫 T-乙 的 Claude 視窗；夥伴同步後台照收
    fn new() -> Rig {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
        let work = tempfile::tempdir().unwrap();
        let sessions = tempfile::tempdir().unwrap();
        put_session_with_id(sessions.path(), 5001, "T-乙", SID);
        Rig { fr, work, sessions }
    }
    /// 不回報 ASN 自己的視窗：它也是待編號，會讓「第一筆失敗就停」的次序看亂數
    fn core(&self, now: u64) -> Core {
        let mut c = cfg(self.work.path(), self.sessions.path());
        c.report_asn_window = false;
        let relay = Arc::new(Relay::new(self.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        let mut core = Core::new(c, relay, Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), Arc::new(|p| p < 90_000), now);
        core.set_created(Arc::new(|p| Some(u64::from(p))));
        core.set_elevated_check(Arc::new(|_| false));
        core
    }
    /// 假後台接下來幾次 `partner_claim` 回什麼狀態碼
    fn script(&self, codes: &[u16]) {
        self.fr.st.lock().unwrap().claims.script = codes.iter().copied().collect();
    }
    /// 假後台收到的 `partner_claim` 請求（引擎是 claude 的，ASN 自己那一筆不算）
    fn claims(&self) -> Vec<Value> {
        self.fr.st.lock().unwrap().claims.posts.iter().filter(|b| b["engine"] == json!("claude")).cloned().collect()
    }
    fn all_claims(&self) -> usize {
        self.fr.st.lock().unwrap().claims.posts.len()
    }
    /// 最近一次夥伴同步送出的那幾筆
    fn posted(&self) -> Vec<Value> {
        let posts = self.fr.st.lock().unwrap().partner_posts.clone();
        posts.last().expect("送過夥伴同步")["windows"].as_array().unwrap().clone()
    }
    fn sync_count(&self) -> usize {
        self.fr.st.lock().unwrap().partner_posts.len()
    }
    /// 最近一次夥伴同步裡 T-乙 帶的代號；整列沒報回 None
    fn reported(&self) -> Option<String> {
        self.posted().iter().find(|w| w["engine"] == json!("claude")).and_then(|w| w["partner_id"].as_str().map(String::from))
    }
    fn file(&self) -> String {
        std::fs::read_to_string(self.work.path().join(PARTNER_DIRECTORY_FILE)).unwrap_or_default()
    }
}

fn id_of(core: &Core) -> String {
    core.roster.first().and_then(|w| w.partner_id.as_ref().map(|id| id.to_string())).expect("有代號")
}

fn derived(claim: &Value) -> String {
    format!("p_{}", &claim["claim_key"].as_str().unwrap()[..20])
}

#[tokio::test]
async fn _2903_新視窗第一輪_暫時編號登記要號鍵_不進夥伴同步_要到之後才上報() {
    let rig = Rig::new();
    rig.script(&[503, 503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let temp = id_of(&core);
    assert_eq!(rig.claims().len(), 1, "要過一次號（回應 503）");
    assert_eq!(rig.reported(), None, "夥伴同步沒帶這個視窗");
    assert!(rig.file().contains("claim_key"), "要號鍵先存進檔");
    // 下一輪：還是同一個暫時編號、仍不上報；要號仍失敗
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(id_of(&core), temp);
    assert_eq!(rig.reported(), None);
    // 後台好了：換成後台給的編號，同一輪的夥伴同步就帶它，要號鍵從存檔消失
    core.refresh_roster(T0 + 20_000).await;
    let claims = rig.claims();
    assert_eq!(claims.len(), 3);
    let real = derived(&claims[2]);
    assert_ne!(real, temp);
    assert_eq!(id_of(&core), real);
    assert_eq!(rig.reported(), Some(real.clone()), "夥伴同步帶的是後台給的編號");
    assert!(!rig.file().contains("claim_key") && rig.file().contains(&real), "存檔裡沒有要號鍵：{}", rig.file());
    // 之後不再要號
    let before = rig.all_claims();
    core.refresh_roster(T0 + 30_000).await;
    assert_eq!(rig.all_claims(), before);
    assert_eq!(rig.reported(), Some(real));
}

#[tokio::test]
async fn _2903_回應丟了_下一輪用同一把鍵再要_重開程式也是() {
    let rig = Rig::new();
    rig.script(&[503, 503]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    core.refresh_roster(T0 + 10_000).await;
    drop(core);
    // 重開：要號鍵是從存檔讀回來的
    let mut again = rig.core(T0 + 20_000);
    again.refresh_roster(T0 + 20_000).await;
    let claims = rig.claims();
    assert_eq!(claims.len(), 3, "三次都帶 T-乙");
    assert_eq!(claims[0]["claim_key"], claims[1]["claim_key"], "重送同一把鍵");
    assert_eq!(claims[1]["claim_key"], claims[2]["claim_key"], "重開之後還是同一把鍵");
    assert!(claims[0].get("name").is_none() && claims[0].as_object().unwrap().keys().all(|k| ["claim_key", "engine", "model"].contains(&k.as_str())), "請求不帶名字：{}", claims[0]);
    assert_eq!(id_of(&again), derived(&claims[2]));
}

#[tokio::test]
async fn _2903_後台沒有這個動作_停止要號_夥伴同步照常送舊號的視窗() {
    let rig = Rig::new();
    // 舊版存下的編號：T-乙 是舊號，另開一個沒有舊號的新視窗 T-丙
    let seeded = json!({ "version": 1, "sessions": { SID: { "partner_id": PID_B, "seen": T0 } } });
    std::fs::write(rig.work.path().join(crate::partner::store::OLD_SESSIONS_FILE), seeded.to_string()).unwrap();
    put_session_with_id(rig.sessions.path(), 5002, "T-丙", "sess-0002-bbbb");
    rig.script(&[404]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let syncs = rig.sync_count();
    assert_eq!(rig.all_claims(), 1, "只有 T-丙 要號（T-乙 是舊號），回 404");
    core.refresh_roster(T0 + 10_000).await;
    core.refresh_roster(T0 + 20_000).await;
    assert_eq!(rig.all_claims(), 1, "停用後不再要號");
    assert_eq!(rig.sync_count(), syncs + 2, "夥伴同步沒有被一起停用");
    let names: Vec<String> = rig.posted().iter().filter_map(|w| w["name"].as_str().map(String::from)).collect();
    assert!(names.iter().any(|n| n == "T-乙"), "舊號的視窗照常上報：{names:?}");
    assert!(!names.iter().any(|n| n == "T-丙"), "待編號的視窗不上報：{names:?}");
    assert_eq!(rig.reported().as_deref(), Some(PID_B));
}

#[tokio::test]
async fn _2903_舊號不進待編號_沒有鍵的視窗也不要號() {
    let rig = Rig::new();
    let seeded = json!({ "version": 1, "sessions": { SID: { "partner_id": PID_B, "seen": T0 } } });
    std::fs::write(rig.work.path().join(crate::partner::store::OLD_SESSIONS_FILE), seeded.to_string()).unwrap();
    let bare = json!({"pid": 5002, "name": "T-丙", "cwd": "D:/x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 1});
    std::fs::write(rig.sessions.path().join("5002.json"), bare.to_string()).unwrap();
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|pid| (pid == 5001).then_some(1)));
    core.refresh_roster(T0).await;
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(rig.claims().len(), 0, "舊號的視窗與沒有鍵的視窗都不要號");
    assert_eq!(rig.reported().as_deref(), Some(PID_B), "舊號照舊上報");
}

#[tokio::test]
async fn _2903_存檔寫不進去_不送要號_寫得進去才送() {
    let rig = Rig::new();
    std::fs::remove_file(rig.sessions.path().join("5001.json")).unwrap();
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    // 存檔位置被一個資料夾占住，寫不進去
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::create_dir(&file).unwrap();
    put_session_with_id(rig.sessions.path(), 5001, "T-乙", SID);
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(rig.claims().len(), 0, "存檔沒寫成，要號鍵不在檔裡，不送");
    assert_eq!(core.log.count("partner_claim not sent"), 1);
    core.refresh_roster(T0 + 20_000).await;
    assert_eq!(rig.claims().len(), 0);
    assert_eq!(core.log.count("partner_claim not sent"), 1, "只記一次");
    std::fs::remove_dir(&file).unwrap();
    core.refresh_roster(T0 + 30_000).await;
    assert_eq!(rig.claims().len(), 1, "寫得進去了才送");
}

#[tokio::test]
async fn _2903_後台對要到的編號說不收_換新暫時號_新鍵_舊鍵的登記不留() {
    let rig = Rig::new();
    let taken = "p_aabbccddeeff00112233";
    rig.fr.st.lock().unwrap().claims.ids = VecDeque::from([taken.to_string()]);
    rig.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": [], "refused": [taken]}));
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let claims = rig.claims();
    assert_eq!(claims.len(), 1);
    let fresh = id_of(&core);
    assert_ne!(fresh, taken, "不收的編號換掉了");
    assert_eq!(rig.reported().as_deref(), Some(taken), "前提：這一輪夥伴同步送的是要到的編號，後台說不收");
    // 下一輪（後台不再說不收）：用新的要號鍵要，不重用舊鍵
    rig.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    core.refresh_roster(T0 + 10_000).await;
    let claims = rig.claims();
    assert_eq!(claims.len(), 2, "新號再要一次");
    assert_ne!(claims[0]["claim_key"], claims[1]["claim_key"], "換了新的要號鍵");
    assert_eq!(id_of(&core), derived(&claims[1]));
    assert!(!rig.file().contains(claims[0]["claim_key"].as_str().unwrap()), "舊鍵不留在存檔");
}

#[tokio::test]
async fn _2903_要號的回應沒有正確的編號_當失敗_下一輪同一把鍵再要() {
    let rig = Rig::new();
    rig.fr.st.lock().unwrap().claims.ids = VecDeque::from(["不是編號".to_string()]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    assert_eq!(core.log.count("partner_claim failed"), 1);
    assert_eq!(rig.reported(), None);
    core.refresh_roster(T0 + 10_000).await;
    let claims = rig.claims();
    assert_eq!(claims.len(), 2);
    assert_eq!(claims[0]["claim_key"], claims[1]["claim_key"]);
    assert_eq!(id_of(&core), derived(&claims[1]));
    assert_eq!(core.log.count("partner_claim failed"), 1, "只記一次");
}

#[tokio::test]
async fn _6721_夥伴已達上限_新視窗不上報_舊夥伴照常同步_後面的照樣去要_有空位自動補上() {
    let rig = Rig::new();
    let seeded = json!({ "version": 1, "sessions": { SID: { "partner_id": PID_B, "seen": T0 } } });
    std::fs::write(rig.work.path().join(crate::partner::store::OLD_SESSIONS_FILE), seeded.to_string()).unwrap();
    put_session_with_id(rig.sessions.path(), 5002, "T-丙", "sess-0002-bbbb");
    put_session_with_id(rig.sessions.path(), 5003, "T-丁", "sess-0003-cccc");
    rig.script(&[409, 409, 409, 409]);
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    let names = |rig: &Rig| -> Vec<String> {
        let mut all: Vec<String> = rig.posted().iter().filter_map(|w| w["name"].as_str().map(String::from)).collect();
        all.sort();
        all
    };
    assert_eq!(rig.all_claims(), 2, "第一位被擋，第二位照樣去要");
    assert_eq!(names(&rig), ["T-乙"], "舊夥伴照常同步，被擋的不上報");
    core.refresh_roster(T0 + 60_000).await;
    assert_eq!(names(&rig), ["T-乙"]);
    for shown in ["T-丙", "T-丁"] {
        assert_eq!(core.log.count(&format!("[ASN] 「{shown}」還沒加進夥伴名單。AI 夥伴已達上限：目前 5 位、上限 5 位，請先封存用不到的夥伴")), 1, "每個視窗只講一次");
    }
    assert_eq!(core.log.count("partner_claim failed"), 0);
    core.refresh_roster(T0 + 120_000).await;
    assert_eq!(names(&rig), ["T-丁", "T-丙", "T-乙"], "有空位之後自動補上");
}
