//! 第五段（其他引擎）的整合測試：ACP 背景工作者（標準 ACP 與 agy 原生）、Codex 視窗，接上真的核心。
//! 引擎的子程序是 node 寫的假程式
//! （src-tauri/tests/fixtures/ 的 fake-acp-worker.mjs、fake-agy.mjs、fake-codex.mjs），完全不啟動真的 claude／gemini／agy／codex；
//! 後端是 127.0.0.1 的假伺服器；家目錄、Codex 資料夾、工作資料夾都是暫存資料夾，不碰使用者真的 .claude／.codex／.gemini／.asn。
use super::*;
use crate::bridge::engines::{self, EngineCtx, EngineEvent, EngineSet, Notice, PidBook};
use crate::bridge::engines::acp_admin::by_shown::ByShown;
use std::path::{Path, PathBuf};
use tokio::sync::mpsc::UnboundedReceiver;

fn now() -> u64 {
    crate::heartbeat::now_ms()
}

fn fake(name: &str) -> String {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name).display().to_string()
}

/// 引擎子程序環境的來源：目前的環境變數（要有 PATH 才找得到 node）加上測試指定的；同名的以測試指定為準
fn eenv(extra: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = crate::bridge::engines::acp_sensitive::env_without_homes().into_iter().filter(|(k, _)| !extra.iter().any(|(e, _)| e.eq_ignore_ascii_case(k)) && !k.to_uppercase().starts_with("FAKE_") && !k.to_uppercase().starts_with("IRORI_CODEX")).collect();
    v.extend(extra.iter().map(|(k, val)| (k.to_string(), val.to_string())));
    v
}

pub(super) fn worker(name: &str, protocol: &str, extra: Value) -> Value {
    let script = if protocol == "agy-stream" { fake("fake-agy.mjs") } else { fake("fake-acp-worker.mjs") };
    let mut w = json!({
        "name": name, "worker_id": format!("wid-{name}"), "engine": "acp", "roster_engine": "gemini", "protocol": protocol, "command": "node", "args": [script], "label": "工作者",
        "env_pass": ["FAKE_ACP_STATE", "FAKE_ACP_LOAD", "FAKE_ACP_AUTH", "FAKE_AGY_STATE", "FAKE_AGY_STUBBORN", "FAKE_AGY_WRITE_MS", "FAKE_AGY_FAIL_EXIT_MS", "FAKE_AGY_ECHO_PID", "FAKE_AGY_WRITE_GATE", "FAKE_AGY_TREE", "FAKE_X", "FAKE_ACP_MODELS", "FAKE_AGY_MODELS"],
    });
    for (k, v) in extra.as_object().unwrap() {
        w[k] = v.clone();
    }
    w
}

pub(super) struct EH {
    pub(super) core: Core,
    fr: FakeRelay,
    work: tempfile::TempDir,
    home: tempfile::TempDir,
    sessions: tempfile::TempDir,
    sink: Arc<FakeSink>,
    pub(super) set: Arc<EngineSet>,
    rx: UnboundedReceiver<EngineEvent>,
    notices: Arc<Mutex<Vec<Notice>>>,
    logs: Arc<Mutex<Vec<String>>>,
    spec: String,
    env: Vec<(String, String)>,
}

impl Drop for EH {
    fn drop(&mut self) {
        self.set.stop();
    }
}

type Booted = (Core, Arc<EngineSet>, UnboundedReceiver<EngineEvent>, Arc<Mutex<Vec<Notice>>>, Arc<Mutex<Vec<String>>>);

async fn boot(fr: &FakeRelay, work: &Path, home: &Path, sessions: &Path, sink: Arc<FakeSink>, spec: &str, env: &[(String, String)]) -> Booted {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let notices: Arc<Mutex<Vec<Notice>>> = Arc::new(Mutex::new(vec![]));
    let logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let (n2, l2) = (notices.clone(), logs.clone());
    let ctx = EngineCtx {
        log: Arc::new(move |m| l2.lock().unwrap().push(m)),
        work_dir: work.to_path_buf(),
        home: home.to_path_buf(),
        agents_file: work.join("agents.json"),
        env: Arc::new(env.to_vec()),
        events: tx,
        notify: Arc::new(move |n| n2.lock().unwrap().push(n)),
        pids: PidBook::new(work),
        data_dir: None,
        handoff_dir: Some(work.join("handoff")),
    };
    let set = engines::build(&ctx, Some(spec)).expect("有載入的引擎");
    let mut core = new_core(fr, work, sessions, sink, now());
    core.set_engines(set.clone());
    set.start();
    set.refresh_all().await;
    core.refresh_roster(now()).await;
    (core, set, rx, notices, logs)
}

pub(super) async fn eh(agents: Option<Value>, env: &[(&str, &str)], spec: &str, claude: &[(&str, &str)]) -> EH {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    // 開新夥伴／接手會讀「啟動設定」；不指走就會去讀本機真的 ~/.asn/launcher.json（守衛會 panic）
    crate::test_guard::isolate_launcher_file();
    let sessions = tempfile::tempdir().unwrap();
    for (i, (n, st)) in claude.iter().enumerate() {
        put_session(sessions.path(), 5000 + i as u32, n, st, 100 + i as u64);
    }
    if let Some(a) = agents {
        std::fs::write(work.path().join("agents.json"), json!({ "workers": a }).to_string()).unwrap();
    }
    // agy 的 conversation 紀錄放暫存資料夾（模擬 --conversation 可恢復）；測試自己指定就用它的
    let agy_state = home.path().join("agy-state");
    std::fs::create_dir_all(&agy_state).unwrap();
    let agy_state = agy_state.display().to_string();
    let mut with_default: Vec<(&str, &str)> = env.to_vec();
    if !env.iter().any(|(k, _)| *k == "FAKE_AGY_STATE") {
        with_default.push(("FAKE_AGY_STATE", &agy_state));
    }
    let env = eenv(&with_default);
    let sink = Arc::new(FakeSink::default());
    let (core, set, rx, notices, logs) = boot(&fr, work.path(), home.path(), sessions.path(), sink.clone(), spec, &env).await;
    EH { core, fr, work, home, sessions, sink, set, rx, notices, logs, spec: spec.into(), env }
}

impl EH {
    /// 橋重啟：同一個工作資料夾，引擎與核心重建
    async fn restart(&mut self) {
        self.set.stop();
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let (core, set, rx, notices, logs) = boot(&self.fr, self.work.path(), self.home.path(), self.sessions.path(), self.sink.clone(), &self.spec, &self.env).await;
        self.core = core;
        self.set = set;
        self.rx = rx;
        self.notices = notices;
        self.logs = logs;
    }
    fn log_text(&self) -> String {
        self.logs.lock().unwrap().join("\n")
    }
    /// 一直處理引擎事件，直到條件成立（最多 90 秒；機器同時在編譯時子程序啟動會慢很多，條件一成立就立刻返回）
    async fn wait(&mut self, what: &str, f: impl Fn(&EH) -> bool) {
        let t0 = std::time::Instant::now();
        loop {
            while let Ok(ev) = self.rx.try_recv() {
                self.core.on_engine_event(ev, now()).await;
            }
            if f(self) {
                return;
            }
            if t0.elapsed() > std::time::Duration::from_secs(90) {
                panic!("等不到：{what}\n--- 引擎 log ---\n{}\n--- 橋 log ---\n{}\n--- 寄出 ---\n{:?}", self.log_text(), self.core.log.recent().join("\n"), self.fr.sent());
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
    }
    /// 放一封信並拉一次。拉信連不上假後端時（機器忙時偶發：橋 log「inbox 連線失敗：error sending request」），
    /// 產品會排退避、由 tick 重拉；這裡的 wait 不 tick，所以照同樣的意思直接再拉，直到假後端真的回過 inbox（最多 10 秒，#994）
    async fn put_pull(&mut self, m: Value) {
        self.fr.put(m);
        for _ in 0..100 {
            let served = self.fr.st.lock().unwrap().inbox_queries.len();
            self.core.pull("test", now()).await;
            if self.fr.st.lock().unwrap().inbox_queries.len() > served {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        panic!("拉信 10 秒都連不上假後端\n--- 橋 log ---\n{}", self.core.log.recent().join("\n"));
    }
    fn bodies(&self) -> Vec<String> {
        self.fr.sent().iter().map(|s| s["body"].as_str().unwrap_or("").to_string()).collect()
    }
    fn last_roster(&self) -> Value {
        self.fr.rosters().last().cloned().unwrap_or(Value::Null)
    }
}

fn to_agent(n: u32, who: &str, body: &str) -> Value {
    mail(n, json!({"to_agent": who, "body": body}))
}

// ================================================================================================
// ACP（標準協定，Gemini CLI 的 --experimental-acp 同一類）
// ================================================================================================

#[tokio::test]
async fn acp_名單帶工作者名與引擎名_收信回覆寄回_第二封不再附說明() {
    let state = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &state.path().display().to_string())], "acp", &[("T-甲", "idle")]).await;
    assert!(h.last_roster()["agents"].as_array().unwrap().contains(&json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini"})), "{}", h.last_roster());
    assert!(h.last_roster()["agents"].as_array().unwrap().iter().any(|a| a["name"] == "T-甲" && a["engine"] == "claude"), "Claude 視窗照舊");
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("第一封回覆", |h| !h.fr.sent().is_empty()).await;
    let s = h.fr.sent();
    assert_eq!((s[0]["reply_to"].as_str(), s[0]["from_agent"].as_str(), s[0]["to_node"].as_str()), (Some(uid(1).as_str()), Some("Gemini"), Some("W")));
    assert!(s[0]["body"].as_str().unwrap().contains("收到：你好 [第1輪 含說明]"), "{}", s[0]["body"]);
    assert_eq!(h.fr.acked(), vec![uid(1)], "已轉交才 ack");
    assert!(h.sink.said.lock().unwrap().is_empty(), "不經 Claude 收發室 worker");
    h.put_pull(to_agent(2, "Gemini", "再問一個")).await;
    h.wait("第二封回覆", |h| h.fr.sent().len() == 2).await;
    let b = h.bodies();
    assert!(b[1].contains("收到：再問一個 [第2輪]"), "同一段對話、不重複附說明：{}", b[1]);
    // 抬頭 engine= 用名單上的名稱
    let head = h.core.log.recent().join("\n");
    assert!(head.contains("handed id=") && head.contains("to=Gemini"));
}

#[tokio::test]
async fn acp_子程序的_pid_記在帳本_關掉引擎後行程真的結束() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "x")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let pids: Vec<u32> = std::fs::read_to_string(h.work.path().join("engine.pids")).unwrap().lines().filter_map(|l| l.parse().ok()).collect();
    assert_eq!(pids.len(), 1, "帳本記著唯一的 ACP 子程序");
    assert!(crate::heartbeat::pid_alive(pids[0]));
    h.set.stop();
    for _ in 0..80 {
        if !crate::heartbeat::pid_alive(pids[0]) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(!crate::heartbeat::pid_alive(pids[0]), "只關記下的 PID，而且真的關掉了");
    // 帳本是行程結束之後才劃掉的：機器忙時會晚一點，等它空了（最多 8 秒）再檢查
    for _ in 0..80 {
        if std::fs::read_to_string(h.work.path().join("engine.pids")).unwrap_or_default().trim().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let left = std::fs::read_to_string(h.work.path().join("engine.pids")).unwrap_or_default();
    assert!(left.trim().is_empty(), "結束後帳本劃掉：{left}");
}

#[tokio::test]
async fn acp_write_明寫_deny_資料夾內的寫入被拒_讀資料夾內放行_回信附被拒動作的備註() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"write": "deny"}}))])), &[], "acp", &[]).await;
    let cwd = h.work.path().join("workers").join("Gemini");
    let outside = h.work.path().join("outside.txt");
    h.put_pull(to_agent(1, "Gemini", &format!("@@EDIT {}\n@@READ {}", outside.display(), cwd.join("a.txt").display()))).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("edit:denied") && b.contains("read:allowed"), "{b}");
    assert!(b.contains("依這個工作者的政策被拒絕了") && b.contains("寫入"), "{b}");
}

#[tokio::test]
async fn acp_write_allow_白名單內放行_白名單外仍拒_fetch_預設放行_network_deny_時拒_execute_明寫_deny_拒() {
    let perms = json!({"write": "allow", "execute": "deny"});
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": perms}))])), &[], "acp", &[]).await;
    let cwd = h.work.path().join("workers").join("Gemini");
    let outside = h.work.path().join("o.txt");
    h.put_pull(to_agent(1, "Gemini", &format!("@@EDIT {}\n@@FETCH http://x\n@@EXEC ls", cwd.join("in.txt").display()))).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("edit:allowed") && b.contains("fetch:allowed") && b.contains("execute:denied"), "{b}");
    h.put_pull(to_agent(2, "Gemini", &format!("@@EDIT {}", outside.display()))).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("edit:denied"), "{}", h.bodies()[1]);
    let mut h2 = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"network": "deny"}}))])), &[], "acp", &[]).await;
    h2.put_pull(to_agent(1, "Gemini", "@@FETCH http://x")).await;
    h2.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert!(h2.bodies()[0].contains("fetch:denied"));
}

#[tokio::test]
async fn acp_ask_寄給原寄件人_回_允許_編號_放行_確認信與最後回覆各自寄對地方() {
    let ask = json!({"notify": ["sender"], "timeout_ms": 20000});
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "ask"}, "ask": ask}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@EXEC ls -la")).await;
    h.wait("授權詢問寄出", |h| !h.notices.lock().unwrap().is_empty()).await;
    let n = h.notices.lock().unwrap()[0].clone();
    assert_eq!((n.to_node.as_str(), n.to_agent.as_deref(), n.from_agent.as_str()), ("W", Some("W-政策"), "Gemini"));
    assert!(n.body.contains("授權詢問") && n.body.contains("指令：ls -la") && n.body.contains("W/W-政策"), "{}", n.body);
    let id: String = n.body.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    // 被問的人用一般信回覆給工作者：引擎攔下，不送進模型
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "body": format!("允許 {id}"), "expects_reply": true}))).await;
    h.wait("最後回覆", |h| h.bodies().iter().any(|b| b.contains("execute:allowed"))).await;
    let b = h.bodies();
    assert!(b.iter().any(|x| x.contains("已收到：允許")), "給批准人的確認：{b:?}");
    let s = h.fr.sent();
    assert!(s.iter().any(|m| m["reply_to"] == uid(1).as_str() && m["body"].as_str().unwrap().contains("execute:allowed")), "最後回覆回給原寄件人（回的是第一封）");
    assert!(s.iter().any(|m| m["reply_to"] == uid(2).as_str() && m["body"].as_str().unwrap().contains("已收到")), "確認信回給批准人（回的是第二封）");
}

#[tokio::test]
async fn acp_ask_逾時一律拒絕_並通知已自動拒絕_沒有人可問直接拒絕() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 300}}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@EXEC rm -rf x")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert!(h.bodies()[0].contains("execute:denied"));
    let bodies: Vec<String> = h.notices.lock().unwrap().iter().map(|n| n.body.clone()).collect();
    assert!(bodies.iter().any(|b| b.contains("逾時，已自動拒絕")), "{bodies:?}");
    // 信不是從節點來的（沒有寄件人）、也沒設 notify 節點：沒有人可問，直接拒絕且不寄任何詢問
    let mut h2 = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "ask"}}))])), &[], "acp", &[]).await;
    h2.put_pull(mail(1, json!({"to_agent": "Gemini", "from_node": "", "from_agent": null, "body": "@@EXEC ls", "trust": "owner"}))).await;
    h2.wait("回覆", |h| h.core.log.has("forwarded id=")).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert!(h2.notices.lock().unwrap().is_empty());
}

#[tokio::test]
async fn acp_全部允許只放行這一輪的同類請求_一次詢問三個指令都放行() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 20000}}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@MULTI")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let body = h.notices.lock().unwrap()[0].body.clone();
    let id: String = body.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "body": format!("全部允許 {id}")}))).await;
    h.wait("回覆", |h| h.bodies().iter().any(|b| b.contains("execute:allowed,execute:allowed,execute:allowed"))).await;
    assert_eq!(h.notices.lock().unwrap().iter().filter(|n| n.body.contains("授權詢問")).count(), 1, "只問一次");
}

#[tokio::test]
async fn acp_agent_宣告_loadsession_重啟後接續同一段對話_沒宣告就開新的並重附說明() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    h.restart().await;
    h.put_pull(to_agent(2, "Gemini", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第2輪]"), "接續同一段對話、不再附說明：{}", h.bodies()[1]);
    assert!(session_of(&h, "wid-Gemini").starts_with("sess-"));
    // 沒宣告 loadSession：重啟後開新 session，並重新附說明
    let state2 = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &state2.path().display().to_string())], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    h.restart().await;
    h.put_pull(to_agent(2, "Gemini", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第1輪 含說明]"), "{}", h.bodies()[1]);
}

#[tokio::test]
async fn acp_啟動時要求登入_名單標_login_required_寄信得到說明_不吞信() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_AUTH", "1")], "acp", &[]).await;
    for _ in 0..100 {
        if h.last_roster()["agents"][0]["status"] == "login-required" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
    }
    assert_eq!(h.last_roster()["agents"][0]["status"], "login-required", "{}", h.last_roster());
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    h.wait("失敗說明", |h| h.bodies().iter().any(|b| b.contains("需要登入"))).await;
    let b = h.bodies().into_iter().find(|b| b.contains("需要登入")).unwrap();
    assert!(b.starts_with("[收發室] 轉交給 Gemini 失敗：") && b.contains("請登入 node"), "{b}");
    assert!(h.fr.acked().contains(&uid(1)), "信沒有被吞：已通知寄件人並 ack");
}

#[tokio::test]
async fn acp_錯誤文字送出前經過遮蔽_給寄件人的說明與名單狀態文字都不含假金鑰() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_AUTH", "sk-FAKExxxxxxxxxxxxxxxx 與 Bearer FAKEtoken123")], "acp", &[]).await;
    for _ in 0..100 {
        if h.last_roster()["agents"][0]["status"] == "login-required" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
    }
    assert_eq!(h.last_roster()["agents"][0]["status"], "login-required", "{}", h.last_roster());
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    h.wait("失敗說明", |h| h.bodies().iter().any(|b| b.contains("需要登入"))).await;
    let b = h.bodies().into_iter().find(|b| b.contains("需要登入")).unwrap();
    assert!(!b.contains("FAKExxxx") && !b.contains("FAKEtoken123"), "說明含未遮蔽的字串：{b}");
    let r = h.last_roster().to_string();
    assert!(!r.contains("FAKExxxx") && !r.contains("FAKEtoken123"), "名單狀態文字含未遮蔽的字串：{r}");
}

#[tokio::test]
async fn acp_太久沒動靜_取消並中止_回報_之後仍可用() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"turn_timeout_ms": 1500}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@SLEEP")).await;
    h.wait("逾時說明", |h| h.bodies().iter().any(|b| b.contains("太久沒有動靜"))).await;
    h.put_pull(to_agent(2, "Gemini", "還在嗎")).await;
    h.wait("之後仍可用", |h| h.bodies().iter().any(|b| b.contains("收到：還在嗎"))).await;
}

#[tokio::test]
async fn acp_沒指定收件人且預設視窗不在線_背景工作者不代收_信留在_inbox() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(mail(1, json!({"to_agent": null}))).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(h.fr.acked().is_empty());
    assert!(h.core.log.has("kept in inbox for the owner"));
}

#[tokio::test]
async fn acp_不需回覆的信照樣處理但不寄回_抬頭_reply_no_內文沒標記也不寄回() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(mail(1, json!({"to_agent": "Gemini", "expects_reply": false, "body": "只是告知"}))).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert!(h.fr.sent().is_empty(), "不需回覆：不寄回");
    // 寄件人是收發室的系統信也不寄回
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "from_agent": "W-收發室", "body": "系統通知"}))).await;
    h.wait("已轉交2", |h| h.fr.acked().contains(&uid(2))).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert!(h.fr.sent().is_empty());
}

#[tokio::test]
async fn acp_指令不存在_名單上不出現_寄信得到明確說明() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"command": "irori-no-such-command-xyz", "args": []}))])), &[], "acp", &[]).await;
    for _ in 0..60 {
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
        if h.core.roster.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(h.core.roster.is_empty(), "起不來的工作者不列入名單：{}", h.log_text());
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    assert!(h.bodies().iter().any(|b| b.contains("找不到名叫「Gemini」的 session")), "{:?}", h.bodies());
}

// ================================================================================================
// agy 原生 stream-json
// ================================================================================================

#[tokio::test]
async fn agy_收信回覆_同一段對話_重啟後_resume() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("收到：你好 [第1輪 full 含說明 cwd=Gemini]"), "{}", h.bodies()[0]);
    h.put_pull(to_agent(2, "Gemini", "再問")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("收到：再問 [第2輪 full cwd=Gemini]"), "{}", h.bodies()[1]);
    h.restart().await;
    h.put_pull(to_agent(3, "Gemini", "三")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("[第3輪 full cwd=Gemini]"), "{}", h.bodies()[2]);
    assert!(session_of(&h, "wid-Gemini").starts_with("conv-"));
}

#[tokio::test]
async fn agy_重開後還是登入失效_存著的舊對話壞了_丟掉改開新對話再試_寄件人看到正常回覆_帳本換新編號() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"ask": {"notify": [{"node": "PC1"}]}}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
    // 第一封：把這段對話標成壞掉（當下的行程照常回覆）
    h.put_pull(to_agent(1, "Gemini", "@@POISON")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let sid = |h: &EH| session_of(h, "wid-Gemini");
    let bad = sid(&h);
    // 橋重啟：新行程用同一個編號接回壞掉的對話 → 401；自動重開還是接回同一段 → 仍 401 → 丟掉它改開新對話，同一封信成功
    h.restart().await;
    h.put_pull(to_agent(2, "Gemini", "你好")).await;
    h.wait("換新對話後回覆", |h| h.bodies().iter().any(|b| b.contains("收到：") && b.contains("下一任") && b.contains("第1輪"))).await;   // 新對話：第一則附換手說明、第 1 輪
    assert!(!h.bodies().iter().any(|b| b.contains("需要登入")), "{:?}", h.bodies());
    assert_ne!(sid(&h), bad, "帳本換成新的對話編號");
    assert!(h.bodies().iter().any(|b| b.contains("收到：") && b.contains("舊對話壞了，這次改開新對話")), "寄件人要知道這次是新對話：{:?}", h.bodies());
    let notices = h.notices.lock().unwrap().clone();
    assert!(notices.iter().any(|n| n.to_node == "PC1" && n.body.contains("已改開新對話")), "{notices:?}");
    assert!(!notices.iter().any(|n| n.body.contains(&bad)), "給擁有者的通知不帶內部對話編號：{notices:?}");
    assert!(h.log_text().contains(&format!("存著的對話 {bad} 重開後仍然 401")), "日誌寫明丟掉的編號：{}", h.log_text());
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "idle");
}

#[tokio::test]
async fn agy_舊對話壞了改開新對話_名下的往來記錄當前情帶進去() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
    let hist = h.work.path().join("handoff");
    std::fs::create_dir_all(&hist).unwrap();
    std::fs::write(hist.join("Gemini.md"), "▌ 2026-10-28 09:00 收到｜擁有者 → Gemini｜id=a1\n預算表放在 D 槽的財務資料夾\n\n").unwrap();
    h.put_pull(to_agent(1, "Gemini", "@@POISON")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    h.restart().await;
    h.put_pull(to_agent(2, "Gemini", "@@ECHO_ALL")).await;
    h.wait("新對話的第一則", |h| h.bodies().iter().any(|b| b.contains("下一任"))).await;
    let got = h.bodies().into_iter().find(|b| b.contains("下一任")).unwrap();
    assert!(got.contains("往來記錄") && got.contains("預算表放在 D 槽的財務資料夾"), "換新對話要把往來記錄帶進去：{got}");
}

#[tokio::test]
async fn agy_網路暫時斷線_等一下自動再試一次_成功就當沒事_還是斷才回暫時連不上_不當成登入問題() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);   // 重試前會先停掉舊驅動，不再靠這段時間等舊行程收尾（#994）
    let dir = tempfile::tempdir().unwrap();
    let m1 = dir.path().join("net1").display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    // 第一封：第一次連線被中斷，等一下再試就成功；寄件人只看到正常回覆
    h.put_pull(to_agent(1, "Gemini", &format!("@@NET_ONCE {m1}"))).await;
    h.wait("再試後成功", |h| h.bodies().iter().any(|b| b.contains("收到：") && b.contains("NET_ONCE"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("暫時連不上") || b.contains("需要登入")), "{:?}", h.bodies());
    assert!(h.log_text().contains("網路暫時斷線") && h.log_text().contains("再試一次後恢復正常"), "{}", h.log_text());
    // 第二封：每次都斷，再試一次仍然斷 → 回「Google 暫時連不上，稍後再試」，不是需要登入
    h.put_pull(to_agent(2, "Gemini", "@@NET")).await;
    h.wait("暫時連不上", |h| h.bodies().iter().any(|b| b.contains("Google 暫時連不上，稍後再試"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("需要登入")), "{:?}", h.bodies());
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_ne!(h.last_roster()["agents"][0]["status"], "login-required");
}

#[tokio::test]
async fn agy_上游回5xx加HTML錯誤頁_等一下自動再試一次_成功就當沒事_還是502就保留原文_不改成連不上() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let dir = tempfile::tempdir().unwrap();
    let m1 = dir.path().join("up1").display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    // 第一封：第一次 502，等一下再試就成功；寄件人只看到正常回覆（#1673）
    h.put_pull(to_agent(1, "Gemini", &format!("@@UP502_ONCE {m1}"))).await;
    h.wait("再試後成功", |h| h.bodies().iter().any(|b| b.contains("收到：") && b.contains("UP502_ONCE"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("(code 502)") || b.contains("出錯")), "{:?}", h.bodies());
    assert!(h.log_text().contains("上游暫時出錯（502）：等") && h.log_text().contains("再試一次後恢復正常"), "{}", h.log_text());
    // 第二封：每次都 502 → 只再試一次，之後照舊回錯誤原文（群組通知靠 (code 502)＋HTML response 認出來，不能被改寫）
    h.put_pull(to_agent(2, "Gemini", "@@UP502")).await;
    h.wait("回錯誤", |h| h.bodies().iter().any(|b| b.contains("(code 502)") && b.contains("HTML response"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("暫時連不上") || b.contains("需要登入")), "{:?}", h.bodies());
    assert_eq!(h.log_text().matches("上游暫時出錯（502）：等").count(), 2, "每封各再試一次、不是無限重試：{}", h.log_text());
}

#[tokio::test]
async fn agy_上游502前這一輪已經動過手_不整封重送_檔案只寫一次() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let mark = h.work.path().join("workers").join("Gemini").join("steps502.txt");
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE_UP502 {}", mark.display()))).await;
    h.wait("可能做了一半", |h| h.bodies().iter().any(|b| b.contains("(code 502)") && b.contains("HTML response") && b.contains("這一輪可能做了一半"))).await;
    // 原文要留著：群組通知靠它認出是上游出錯（#1366），不能退回「沒有轉交」
    let body = h.bodies().into_iter().find(|b| b.contains("這一輪可能做了一半")).unwrap();
    assert!(crate::bridge::engines::acp_policy::upstream_5xx(&body) == Some(502), "{body}");
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    assert_eq!(std::fs::read_to_string(&mark).unwrap().lines().count(), 1, "只動手一次，沒有被重送");
    assert!(!h.log_text().contains("上游暫時出錯（502）：等"), "{}", h.log_text());
}

#[tokio::test]
async fn agy_網路重試時舊行程還沒結束_也要開新的行程重試_不沿用快結束的舊驅動() {
    // 假 agy 回網路錯誤後 3 秒才結束、重試只等 50 毫秒：重試時舊行程一定還活著。
    // 沿用它的話，重試的回覆會來自同一個行程（pid 相同），平常還會被它稍後的結束結案成 crash（#752、#994）
    crate::bridge::engines::acp_worker::test_hooks::net_wait_for("SlowExit", 50);
    let dir = tempfile::tempdir().unwrap();
    let mark = dir.path().join("net-slow");
    let mut h = eh(Some(json!([worker("SlowExit", "agy-stream", json!({}))])), &[("FAKE_AGY_FAIL_EXIT_MS", "3000"), ("FAKE_AGY_ECHO_PID", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "SlowExit", &format!("@@NET_ONCE {}", mark.display()))).await;
    h.wait("再試後成功", |h| h.bodies().iter().any(|b| b.contains("收到：") && b.contains("NET_ONCE"))).await;
    let failed_pid = std::fs::read_to_string(&mark).unwrap().trim().to_string();
    let body = h.bodies().into_iter().find(|b| b.contains("收到：") && b.contains("NET_ONCE")).unwrap();
    assert!(body.contains("(pid=") && !body.contains(&format!("(pid={failed_pid})")), "重試要開新的行程，不能沿用還沒結束的舊行程：斷線的行程 pid={failed_pid}，回覆：{body}");
    assert!(h.log_text().contains("再試一次後恢復正常"), "{}", h.log_text());
}

#[tokio::test]
async fn agy_網路重試的等待期間工作者被停掉_不重開驅動_不重試_結案這一輪() {
    crate::bridge::engines::acp_worker::test_hooks::net_wait_for("StopWait", 1500);
    let mut h = eh(Some(json!([worker("StopWait", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "StopWait", "@@NET")).await;
    h.wait("進入等待", |h| h.log_text().contains("網路暫時斷線：等")).await;
    h.set.stop();
    tokio::time::sleep(std::time::Duration::from_millis(2200)).await;
    let log = h.log_text();
    assert!(log.contains("等待重試期間工作者已被關閉：不再重試"), "{log}");
    assert!(!log.contains("再試一次後恢復正常") && !log.contains("再試一次仍然斷線"), "等待後不能又拉起驅動重送：{log}");
}

/// #2350：agy 被停止時要連它開的子程序、孫程序一起收（假 agy 啟動時開 子→孫，睡著不退出）。
/// Windows 的 `taskkill /T` 收整棵；Linux／macOS 的 `pkill -P` 只收到直接子程序（已知限制），那裡只斷言 agy 與子程序
#[tokio::test]
async fn agy_停止時整棵程序樹都被結束_含子程序與孫程序() {
    let tree = tempfile::tempdir().unwrap();
    let base = tree.path().join("tree").display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_TREE", &base)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "x")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let read = |p: String| std::fs::read_to_string(p).ok().and_then(|t| t.trim().parse::<u32>().ok());
    let mut pids = (None, None);
    for _ in 0..300 {
        pids = (read(format!("{base}.c")), read(format!("{base}.g")));
        if pids.0.is_some() && pids.1.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let (child, grand) = (pids.0.expect("子程序 pid"), pids.1.expect("孫程序 pid"));
    let agy: Vec<u32> = std::fs::read_to_string(h.work.path().join("engine.pids")).unwrap().lines().filter_map(|l| l.parse().ok()).collect();
    assert_eq!(agy.len(), 1, "帳本記著唯一的 agy 子程序");
    assert!(crate::heartbeat::pid_alive(child) && crate::heartbeat::pid_alive(grand), "樹要先真的活著");
    h.set.stop();
    let mut must_die = vec![agy[0], child];
    if cfg!(windows) {
        must_die.push(grand);
    }
    for _ in 0..200 {
        if must_die.iter().all(|p| !crate::heartbeat::pid_alive(*p)) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let alive: Vec<u32> = [agy[0], child, grand].into_iter().filter(|p| crate::heartbeat::pid_alive(*p)).collect();
    // 收尾：失敗也不留孤兒（只結束這棵樹自己開的 pid）
    for p in [grand, child] {
        let _ = crate::bridge::orphans::kill_tree(p);
    }
    assert!(must_die.iter().all(|p| !alive.contains(p)), "停止 agy 要結束整棵程序樹，還活著的：{alive:?}");
}

#[tokio::test]
async fn agy_網路斷線前這一輪已經動過手_不整封重送_回可能做了一半_檔案只寫一次() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);   // 重試前會先停掉舊驅動，不再靠這段時間等舊行程收尾（#994）
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let mark = h.work.path().join("workers").join("Gemini").join("steps.txt");
    // 先有工具步驟（寫了一行）才斷線：不能重送，否則會寫第二次
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE_NET {}", mark.display()))).await;
    h.wait("可能做了一半", |h| h.bodies().iter().any(|b| b.contains("網路斷線，這一輪可能做了一半"))).await;
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    assert_eq!(std::fs::read_to_string(&mark).unwrap().lines().count(), 1, "只動手一次，沒有被重送");
    assert!(!h.bodies().iter().any(|b| b.contains("暫時連不上") || b.contains("需要登入")), "{:?}", h.bodies());
    assert!(!h.log_text().contains("等 0 秒自動再試") && !h.log_text().contains("網路暫時斷線：等"), "{}", h.log_text());
}

#[tokio::test]
async fn agy_丟掉舊對話後新對話也登入失效_是真的沒登入_舊對話編號放回去_下一封照舊接著聊() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
    let sid = |h: &EH| session_of(h, "wid-Gemini");
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let before = sid(&h);
    // 永遠登入失效：重開仍 401 → 丟掉舊對話開新的也 401 → 是真的沒登入，編號要放回去
    h.put_pull(to_agent(2, "Gemini", "@@AUTH")).await;
    h.wait("需要登入", |h| h.bodies().iter().any(|b| b.contains("需要登入"))).await;
    assert_eq!(sid(&h), before, "新對話也失效時，舊對話編號放回去");
    // 好了之後下一封接著原本那段對話聊（不附換手說明）
    h.put_pull(to_agent(3, "Gemini", "好了")).await;
    h.wait("接著聊", |h| h.bodies().iter().any(|b| b.contains("收到：好了"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("下一任")), "{:?}", h.bodies());
    assert_eq!(sid(&h), before);
}

#[tokio::test]
async fn agy_丟掉舊對話後開不起新驅動_暫時的錯不能讓對話丟掉_編號與開場狀態放回去() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("FailSpawn", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
    let sid = |h: &EH| session_of(h, "wid-FailSpawn");
    h.put_pull(to_agent(1, "FailSpawn", "你好")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let before = sid(&h);
    // 這一封：401 → 自動重開（第 1 次開驅動）仍 401 → 丟掉舊對話後再開驅動（第 2 次）暫時失敗
    crate::bridge::engines::acp_worker::test_hooks::fail_spawn_in("FailSpawn", 2);
    h.put_pull(to_agent(2, "FailSpawn", "@@AUTH")).await;
    h.wait("丟掉舊對話", |h| h.log_text().contains("丟掉它，改開新對話再試一次")).await;
    h.wait("失敗回報", |h| h.bodies().iter().any(|b| b.contains("暫時開不起新驅動") || b.contains("出錯") || b.contains("起不來"))).await;
    assert_eq!(sid(&h), before, "開不起新驅動：舊對話編號放回去");
    // 下一封恢復正常，接著原本那段聊、不當成新對話
    h.put_pull(to_agent(3, "FailSpawn", "好了")).await;
    h.wait("接著聊", |h| h.bodies().iter().any(|b| b.contains("收到：好了"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("下一任")), "{:?}", h.bodies());
    assert_eq!(sid(&h), before);
}

#[tokio::test]
async fn acp_通用驅動網路斷線_不知道這一輪有沒有動過手_不自動重送_回可能做了一半() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);   // 重試前會先停掉舊驅動，不再靠這段時間等舊行程收尾（#994）
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@NET")).await;
    h.wait("可能做了一半", |h| h.bodies().iter().any(|b| b.contains("網路斷線，這一輪可能做了一半"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("暫時連不上") || b.contains("需要登入")), "{:?}", h.bodies());
    assert!(h.log_text().contains("不自動重送") && !h.log_text().contains("網路暫時斷線：等"), "{}", h.log_text());
}

#[tokio::test]
async fn agy_子行程環境是白名單_金鑰不外洩_env_pass_才帶() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("OPENAI_API_KEY", "sk-should-not-leak"), ("FAKE_X", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@ENV OPENAI_API_KEY")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("[env OPENAI_API_KEY=absent]"), "{}", h.bodies()[0]);
    h.put_pull(to_agent(2, "Gemini", "@@ENV FAKE_X")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[env FAKE_X=present]"), "{}", h.bodies()[1]);
    h.put_pull(to_agent(3, "Gemini", "@@ENV PATH")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("[env PATH=present]"), "白名單內的 PATH 要有：{}", h.bodies()[2]);
}

/// agy 用的使用者資料夾指到暫存資料夾（不碰真的 ~/.gemini）
fn agy_home() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

#[tokio::test]
async fn agy_資料夾外寫檔被絆線中止_接回同一段對話請它換位置_做完照常回覆_檔案沒寫成_下一封仍可用() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let gate = WriteGate::new();
    let gd = gate.dir();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up), ("FAKE_AGY_WRITE_GATE", &gd)], "acp", &[]).await;
    let target = h.work.path().join("outside.txt");
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE {}", target.display()))).await;
    h.wait("換位置後回覆", |h| !h.bodies().is_empty()).await;
    let b = h.bodies().remove(0);
    // 假 agy 回「收到：<送給它的話>」：送的是換位置的提醒，而且是同一段對話（第 2 輪）
    assert!(b.contains("收到：（收發室提醒）這個位置不能寫") && b.contains("[第2輪"), "{b}");
    assert!(!b.contains("想做不被允許的事"), "{b}");
    // 被擋的那一次可能已經寫進去了：回覆後面照實附一行
    assert!(b.contains(&format!("（收發室）中途有一次寫到不允許的位置：{}，已中止並請它改寫到工作資料夾；那個位置可能已經留下檔案。", target.display())), "{b}");
    assert!(h.log_text().contains("接回同一段對話"), "{}", h.log_text());
    gate.killed_before_write(&target, "資料夾外寫檔").await;
    h.put_pull(to_agent(2, "Gemini", "還在嗎")).await;
    h.wait("下一封", |h| h.bodies().iter().any(|b| b.contains("還在嗎 [第3輪"))).await;
}

/// 假 agy 的寫檔閘門（FAKE_AGY_WRITE_GATE，#994）：假 agy 送出寫檔步驟後先記下自己的 pid，等測試放行才真的寫。
/// 絆線測試不再靠「假 agy 晚一點寫、測試晚一點看」的時間差：被擋的寫檔等到寫檔的行程真的被殺，再確認檔案沒出現；
/// 允許的寫檔先放行。沒被殺的行程會一直卡在閘門前，所以「被殺」才是要等的事件，不是「檔案沒出現」
struct WriteGate(tempfile::TempDir);

impl WriteGate {
    fn new() -> Self {
        WriteGate(tempfile::tempdir().unwrap())
    }
    /// 給 eh 的環境變數值
    fn dir(&self) -> String {
        self.0.path().display().to_string()
    }
    /// 和 fake-agy.mjs 同一個規則：路徑裡非英數字換成 _、取最後 120 字
    fn key(&self, target: &Path) -> String {
        let s: Vec<char> = target.display().to_string().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        let tail: String = s[s.len().saturating_sub(120)..].iter().collect();
        self.0.path().join(tail).display().to_string()
    }
    /// 允許的寫檔：先放行，假 agy 一走到寫檔就寫
    fn open(&self, target: &Path) {
        std::fs::write(format!("{}.go", self.key(target)), "").unwrap();
    }
    /// 被擋的寫檔：等到假 agy 走到寫檔（記下 pid），再等這些行程都真的結束（被殺），最後確認檔案沒出現
    async fn killed_before_write(&self, target: &Path, what: &str) {
        let file = format!("{}.pid", self.key(target));
        let mut pids = Vec::new();
        for _ in 0..200 {
            pids = std::fs::read_to_string(&file).unwrap_or_default().lines().filter_map(|l| l.trim().parse::<u64>().ok()).collect();
            if !pids.is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(!pids.is_empty(), "{what}：假 agy 沒走到寫檔");
        for pid in pids {
            wait_dead(pid, &format!("{what}（寫檔的行程要被殺）")).await;
        }
        assert!(!target.exists(), "{what}：{}", target.display());
    }
}

#[tokio::test]
async fn agy_換位置一輪只給一次_再寫錯位置照舊中止並明確回報() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let gate = WriteGate::new();
    let gd = gate.dir();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up), ("FAKE_AGY_STUBBORN", "1"), ("FAKE_AGY_WRITE_GATE", &gd)], "acp", &[]).await;
    let target = h.work.path().join("outside.txt");
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE {}", target.display()))).await;
    h.wait("寫檔被中止", |h| h.bodies().iter().any(|b| b.contains("想做不被允許的事"))).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("寫入：檔案：") && b.contains("outside.txt") && b.contains("檔案可能已經被寫入"), "{b}");
    assert_eq!(h.log_text().matches("接回同一段對話").count(), 1, "{}", h.log_text());
    gate.killed_before_write(&target, "換位置後又寫錯位置（兩次寫檔的行程都要被殺）").await;
    h.put_pull(to_agent(2, "Gemini", "還在嗎")).await;
    h.wait("下一封", |h| h.bodies().iter().any(|b| b.contains("還在嗎"))).await;
}

#[tokio::test]
async fn agy_寫到放登入資料的地方_不給換位置_直接中止() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let gate = WriteGate::new();
    let gd = gate.dir();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up), ("FAKE_AGY_WRITE_GATE", &gd)], "acp", &[]).await;
    std::fs::create_dir_all(uh.path().join(".gemini")).unwrap();
    let target = uh.path().join(".gemini").join("x.json");
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE {}", target.display()))).await;
    h.wait("寫檔被中止", |h| h.bodies().iter().any(|b| b.contains("想做不被允許的事"))).await;
    assert!(!h.log_text().contains("接回同一段對話"), "{}", h.log_text());
    gate.killed_before_write(&target, "寫到放登入資料的地方").await;
}

#[tokio::test]
async fn agy_任一段對話的資料夾可寫_系統目錄_brain_本身與登入資料不行() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let gate = WriteGate::new();
    let gd = gate.dir();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up), ("FAKE_AGY_WRITE_GATE", &gd)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "先開對話")).await;
    h.wait("第一輪", |h| h.bodies().len() == 1).await;
    let sid = session_of(&h, "wid-Gemini");
    let brain =uh.path().join(".gemini").join("antigravity-cli").join("brain");
    let scratch = brain.join(&sid).join("scratch");
    std::fs::create_dir_all(&scratch).unwrap();
    std::fs::create_dir_all(brain.join(&sid).join(".system_generated")).unwrap();
    std::fs::create_dir_all(brain.join("conv-other").join("scratch")).unwrap();
    // 放行：scratch、這段對話資料夾本身的檔（分析檔）、別段對話的資料夾（換班後改舊段寫的文件）
    let oks = [scratch.join("pr_comment.md"), brain.join(&sid).join("analysis.md"), brain.join("conv-other").join("old.md")];
    for (i, ok) in oks.iter().enumerate() {
        gate.open(ok);
        h.put_pull(to_agent(2 + i as u32, "Gemini", &format!("@@WRITE {}", ok.display()))).await;
        h.wait("寫進對話資料夾", |h| h.bodies().len() == 2 + i).await;
        assert!(h.bodies()[1 + i].contains("已寫入"), "{}", h.bodies()[1 + i]);
        assert!(ok.exists(), "{}", ok.display());
    }
    // 中止：任一段的 .system_generated、直接寫在 brain 底下、~/.gemini 的登入資料
    let bads = [brain.join(&sid).join(".system_generated").join("x.txt"), brain.join("conv-other").join(".system_generated").join("x.txt"), brain.join("x.txt"), uh.path().join(".gemini").join("oauth_creds.json")];
    for (i, bad) in bads.iter().enumerate() {
        let n = h.bodies().len();
        h.put_pull(to_agent(10 + i as u32, "Gemini", &format!("@@WRITE {}", bad.display()))).await;
        h.wait("被擋", |h| h.bodies().len() > n).await;
        assert!(h.bodies()[n].contains("想做不被允許的事"), "{}", h.bodies()[n]);
        gate.killed_before_write(bad, "對話資料夾以外的位置").await;
    }
}

#[tokio::test]
async fn agy_write_allow_資料夾內可寫_資料夾外仍被擋_提醒它換位置() {
    let gate = WriteGate::new();
    let gd = gate.dir();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"permissions": {"write": "allow"}}))])), &[("FAKE_AGY_WRITE_GATE", &gd)], "acp", &[]).await;
    let inside = h.work.path().join("workers").join("Gemini").join("ok.txt");
    gate.open(&inside);
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE {}", inside.display()))).await;
    h.wait("寫入完成", |h| h.bodies().iter().any(|b| b.contains("已寫入"))).await;
    assert!(inside.exists());
    let outside = h.work.path().join("no.txt");
    h.put_pull(to_agent(2, "Gemini", &format!("@@WRITE {}", outside.display()))).await;
    h.wait("被擋後提醒換位置", |h| h.bodies().iter().any(|b| b.contains("這個位置不能寫"))).await;
    gate.killed_before_write(&outside, "資料夾外仍被擋").await;
}

#[tokio::test]
async fn agy_指令明寫_deny_被拒_回報沒有回覆內容加被政策拒絕的動作_預設_execute_allow_用放行旗標() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"permissions": {"execute": "deny"}}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@RUN dir")).await;
    h.wait("失敗說明", |h| h.bodies().iter().any(|b| b.contains("沒有產出回覆文字"))).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("被政策拒絕") && b.contains("指令：dir"), "{b}");
    let mut h2 = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h2.put_pull(to_agent(1, "Gemini", "@@RUN dir")).await;
    h2.wait("放行", |h| h.bodies().iter().any(|b| b.contains("ran: dir (full)"))).await;
}

#[tokio::test]
async fn agy_讀不到檔案這類工具錯誤不算被政策拒絕() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@MISSING")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("找不到那個檔案") && !b.contains("被拒絕"), "{b}");
}

#[tokio::test]
async fn agy_execute_ask_指令被拒後事後問人_同意就用放行模式重跑_之後回到一般模式() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 20000}}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@RUN make")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let body = h.notices.lock().unwrap()[0].body.clone();
    assert!(body.contains("指令：make"), "{body}");
    let id: String = body.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "body": format!("允許 {id}")}))).await;
    h.wait("重跑", |h| h.bodies().iter().any(|b| b.contains("ran-after-grant (full)"))).await;
    h.put_pull(to_agent(3, "Gemini", "之後")).await;
    h.wait("回到一般模式", |h| h.bodies().iter().any(|b| b.contains("之後") && b.contains("normal"))).await;
}

#[tokio::test]
async fn agy_沒登入_額度用完_回報並標示狀態_通知指定的人() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"ask": {"notify": [{"node": "PC1"}]}}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@AUTH")).await;
    h.wait("需要登入", |h| h.bodies().iter().any(|b| b.contains("需要登入"))).await;
    let b = h.bodies().into_iter().find(|b| b.contains("需要登入")).unwrap();
    assert!(b.contains("請在終端機執行 agy"), "{b}");
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "login-required");
    let n = h.notices.lock().unwrap().clone();
    assert!(n.iter().any(|x| x.to_node == "PC1" && x.body.starts_with("［工作者狀態］")), "{n:?}");
    // 好了之後下一封成功並恢復 idle（agy 重新啟動；@@AUTH 只會讓那一封失敗）
    h.put_pull(to_agent(2, "Gemini", "好了")).await;
    h.wait("成功", |h| h.bodies().iter().any(|b| b.contains("收到：好了"))).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "idle");
    h.put_pull(to_agent(3, "Gemini", "@@QUOTA")).await;
    h.wait("額度", |h| h.bodies().iter().any(|b| b.contains("額度用完了"))).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "quota");
}

#[tokio::test]
async fn agy_登入失效_自動重開一次把同一封信再試_成功就不報需要登入_一小時內不重複重開() {
    let dir = tempfile::tempdir().unwrap();
    let m1 = dir.path().join("once1").display().to_string();
    let m2 = dir.path().join("once2").display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    // 第一封：舊驅動回 401，自動重開後同一封信成功；寄件人只看到正常回覆
    h.put_pull(to_agent(1, "Gemini", &format!("@@AUTH_ONCE {m1}"))).await;
    h.wait("重試後成功", |h| h.bodies().iter().any(|b| b.contains("收到：") && b.contains("AUTH_ONCE"))).await;
    assert!(!h.bodies().iter().any(|b| b.contains("需要登入")), "{:?}", h.bodies());
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "idle");
    // 第二封又 401：一小時內已經自動重開過，不再重開，照舊回報需要登入
    h.put_pull(to_agent(2, "Gemini", &format!("@@AUTH_ONCE {m2}"))).await;
    h.wait("需要登入", |h| h.bodies().iter().any(|b| b.contains("需要登入"))).await;
}

// ---- #845：重開 ASN 時，交給內建通道的群組點名會丟（#828 的群組這條）

/// 一個群組、我（成員 Gemini，通道）被點名的訊息們。`forMe` 只有被點名的才有
fn room_for(h: &EH, msgs: Vec<(u64, &str)>) {
    let messages: Vec<Value> = msgs
        .iter()
        .map(|(seq, body)| json!({"seq": seq, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": body, "mentions": [], "at": "t", "forMe": {"Gemini": true}}))
        .collect();
    let last = msgs.last().map(|m| m.0).unwrap_or(0);
    let room = json!({"id": "R1", "name": "專案群", "last_seq": last, "mine": [{"member": "W~Gemini", "read_seq": 1}], "messages": messages});
    h.fr.st.lock().unwrap().rooms = vec![room];
}

fn room_cursor(h: &EH) -> u64 {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(h.work.path().join("rooms-cursor.json")).unwrap_or_else(|_| "{}".into())).unwrap();
    v.as_object().and_then(|o| o.values().next()).and_then(Value::as_u64).unwrap_or(0)
}

#[tokio::test]
async fn 群組點名交給通道_這一輪沒做完就重開_游標退回_重開後再轉交一次() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = h.work.path().join("gate-room");
    room_for(&h, vec![(2, &format!("請處理這件事
@@GATE {}", gate.display()))]);
    h.core.pull_rooms(now()).await;
    h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    assert_eq!(room_cursor(&h), 2, "前提：轉交後游標已前進，重開前才會丟");
    h.restart().await;
    assert_eq!(room_cursor(&h), 1, "重開時沒做完的通道點名：游標退回它前面");
    std::fs::write(&gate, "go").unwrap();
    h.core.pull_rooms(now()).await;
    let n = h.core.log.recent().iter().filter(|l| l.contains("handed room=R1 #2")).count();
    assert_eq!(n, 1, "新核心把它再轉交一次");
    assert_eq!(room_cursor(&h), 2);
}

#[tokio::test]
async fn 群組點名交給通道_上一輪其實已經回了_重開後不退回游標_群組只收到一則回覆() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = h.work.path().join("gate-room3");
    room_for(&h, vec![(2, &format!("請處理這件事
@@GATE {}", gate.display()))]);
    h.core.pull_rooms(now()).await;
    h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    std::fs::write(&gate, "go").unwrap();
    h.wait("回覆貼進群組", |h| !h.fr.st.lock().unwrap().room_posts.is_empty()).await;
    assert_eq!(h.fr.st.lock().unwrap().room_posts.len(), 1, "前提：重開前群組已經收到一則回覆");
    h.restart().await;
    h.core.pull_rooms(now()).await;
    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
    assert_eq!(h.fr.st.lock().unwrap().room_posts.len(), 1, "重開後群組不會再收到第二則");
    assert_eq!(room_cursor(&h), 2, "已經回過的不退回游標");
}

#[tokio::test]
async fn 群組點名交給通道_回覆已貼出但這一輪的結束還沒處理就重開_不退回游標() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = h.work.path().join("gate-room4");
    room_for(&h, vec![(2, &format!("請處理這件事
@@GATE {}", gate.display()))]);
    h.core.pull_rooms(now()).await;
    h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    // 手動改存檔：把這則標成「已經回過」（回覆貼出了、結束記號還沒處理）
    let f = h.work.path().join("pending.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    let item = v["pending"].as_array_mut().unwrap().iter_mut().find(|p| p["room"].is_object()).expect("前提：存檔裡有這則群組項目");
    assert_eq!(item["channel"], json!(true), "前提：它被標成通道項目");
    item["replied"] = json!(true);
    std::fs::write(&f, v.to_string()).unwrap();
    h.restart().await;
    assert_eq!(room_cursor(&h), 2, "已經回過的不退回游標，群組不會收到第二則");
}

#[tokio::test]
async fn 群組點名交給通道_第二則沒做完_第三則已回完_重開後只補第二則() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = h.work.path().join("gate-room5");
    room_for(&h, vec![(2, &format!("第二則
@@GATE {}", gate.display())), (3, "第三則")]);
    h.core.pull_rooms(now()).await;
    h.wait("兩則都交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #3"))).await;
    assert_eq!(room_cursor(&h), 3);
    // 手動改存檔：第三則已經回完（紀錄清掉），第二則還沒做完
    let f = h.work.path().join("pending.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    let items = v["pending"].as_array_mut().unwrap();
    let before = items.len();
    items.retain(|p| p["room"]["seq"] != json!(3));
    assert_eq!(before - items.len(), 1, "前提：存檔裡有第三則，而且只拿掉它");
    assert!(items.iter().any(|p| p["room"]["seq"] == json!(2) && p["channel"] == json!(true)), "前提：第二則還在、是通道項目");
    std::fs::write(&f, v.to_string()).unwrap();
    h.restart().await;
    std::fs::write(&gate, "go").unwrap();
    h.core.pull_rooms(now()).await;
    let log = h.core.log.recent();
    assert_eq!(log.iter().filter(|l| l.contains("handed room=R1 #2")).count(), 1, "沒做完的第二則補轉交一次");
    assert_eq!(log.iter().filter(|l| l.contains("handed room=R1 #3")).count(), 0, "已回完的第三則不能再轉交（否則群組收到第二次回覆）");
    assert_eq!(room_cursor(&h), 3, "補完後游標回到原位");
}

/// 兩則點名都交出去、游標到 3，再把存檔改成指定的狀態；回傳閘門檔（放行用）
async fn two_room_msgs(h: &mut EH, tag: &str, done3: bool) -> std::path::PathBuf {
    let gate = h.work.path().join(format!("gate-{tag}"));
    room_for(h, vec![(2, &format!("第二則
@@GATE {}", gate.display())), (3, "第三則")]);
    h.core.pull_rooms(now()).await;
    h.wait("兩則都交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #3"))).await;
    assert_eq!(room_cursor(h), 3);
    let f = h.work.path().join("pending.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    let items = v["pending"].as_array_mut().unwrap();
    if done3 {
        let before = items.len();
        items.retain(|p| p["room"]["seq"] != json!(3));
        assert_eq!(before - items.len(), 1, "前提：存檔裡有第三則，而且只拿掉它");
    }
    for seq in if done3 { vec![2] } else { vec![2, 3] } {
        assert!(items.iter().any(|p| p["room"]["seq"] == json!(seq) && p["channel"] == json!(true)), "前提：第 {seq} 則還在、是通道項目");
    }
    std::fs::write(&f, v.to_string()).unwrap();
    gate
}

fn handed(h: &EH, seq: u64) -> usize {
    h.core.log.recent().iter().filter(|l| l.contains(&format!("handed room=R1 #{seq} "))).count()
}

#[tokio::test]
async fn 群組點名交給通道_第二則第三則都沒做完_重開後兩則都補() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = two_room_msgs(&mut h, "both", false).await;
    h.restart().await;
    std::fs::write(&gate, "go").unwrap();
    h.core.pull_rooms(now()).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1), "兩則都沒做完：兩則都要補，不能丟第三則");
    assert_eq!(room_cursor(&h), 3);
}

#[tokio::test]
async fn 群組點名交給通道_補轉交之前又重開一次_已回完的第三則仍不重複() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = two_room_msgs(&mut h, "twice", true).await;
    h.restart().await;
    h.restart().await; // 補轉交之前再重開：補的清單要跟著游標存檔，不能只在記憶體
    std::fs::write(&gate, "go").unwrap();
    h.core.pull_rooms(now()).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 0), "第二則補一次；已回完的第三則不能因為再重開一次又被轉交");
    assert_eq!(room_cursor(&h), 3);
}

#[tokio::test]
async fn 群組點名交給通道_重開後再轉交仍沒做完_再重開不再補轉交() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let gate = h.work.path().join("gate-room2");
    room_for(&h, vec![(2, &format!("請處理這件事
@@GATE {}", gate.display()))]);
    h.core.pull_rooms(now()).await;
    h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    h.restart().await;
    h.core.pull_rooms(now()).await; // 第二次轉交，閘門仍關著
    h.wait("再交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    h.restart().await;
    assert_eq!(room_cursor(&h), 2, "已重送過一次還沒做完：不再退回游標，避免每次重開都重跑");
    assert!(h.core.log.recent().iter().any(|l| l.contains("giving up")));
}

#[tokio::test]
async fn agy_太久沒動靜_中止並回報_行程崩潰_回報_之後仍可用() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"turn_timeout_ms": 1500}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@SLEEP")).await;
    h.wait("逾時", |h| h.bodies().iter().any(|b| b.contains("太久沒有動靜"))).await;
    h.put_pull(to_agent(2, "Gemini", "@@CRASH")).await;
    h.wait("崩潰", |h| h.bodies().iter().any(|b| b.contains("中途結束了"))).await;
    h.put_pull(to_agent(3, "Gemini", "好了")).await;
    h.wait("仍可用", |h| h.bodies().iter().any(|b| b.contains("收到：好了"))).await;
}

#[tokio::test]
async fn agy_佇列_一次一輪_依序回覆_忙碌時名單是_busy_超過上限先不收() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"queue_max": 2}))])), &[], "acp", &[]).await;
    // 第一封卡在閘門：假 agy 等到閘門檔出現才回（#498：不靠時間，斷言 busy 與「先不收」時第一輪一定還在進行）
    let gate = h.work.path().join("gate-1");
    h.fr.put(to_agent(1, "Gemini", &format!("甲\n@@GATE {}", gate.display())));
    h.fr.put(to_agent(2, "Gemini", "乙"));
    h.fr.put(to_agent(3, "Gemini", "丙"));
    h.core.pull("test", now()).await;
    h.set.refresh_all().await;
    assert_eq!(h.set.windows()[0].status.as_deref(), Some("busy"));
    assert!(h.bodies().iter().all(|x| !x.contains("收到：")), "放行前不該有回覆：{:?}", h.bodies());
    std::fs::write(&gate, "go").unwrap();
    h.wait("兩封回覆", |h| h.bodies().iter().filter(|b| b.contains("收到：")).count() == 2).await;
    let b = h.bodies();
    assert!(b.iter().any(|x| x.contains("前面還排著 2 封信，這封先不收")), "{b:?}");
    let order: Vec<&String> = b.iter().filter(|x| x.contains("收到：")).collect();
    assert!(order[0].contains("甲") && order[1].contains("乙"), "依序：{order:?}");
}

// ================================================================================================
// Codex
// ================================================================================================

const CA: &str = "00000000-0000-7000-8000-000000000001";
const CB: &str = "00000000-0000-7000-8000-000000000002";
const CC: &str = "00000000-0000-7000-8000-000000000003";

struct Cx {
    env: Vec<(String, String)>,
    dir: PathBuf,
    state: PathBuf,
    calls: PathBuf,
}

/// 假的 Codex 家目錄：state（執行緒）、session_index.jsonl（名字）、thread-writer-locks（誰開著）
fn codex_fx(base: &Path, threads: Vec<Value>, open: &[&str], login: bool, limit: bool, extra: &[(&str, &str)]) -> Cx {
    let home = base.join("codex-home");
    std::fs::create_dir_all(home.join("thread-writer-locks")).unwrap();
    let (state, calls) = (base.join("state.json"), base.join("calls.jsonl"));
    let full: Vec<Value> = threads
        .into_iter()
        .map(|mut t| {
            let id = t["id"].as_str().unwrap().to_string();
            if t.get("path").is_none() {
                let f = base.join(format!("rollout-{id}.jsonl"));
                std::fs::write(&f, "{\"type\":\"turn_context\",\"payload\":{\"approval_policy\":\"on-request\",\"sandbox_policy\":{\"type\":\"workspace-write\"}}}\n").unwrap();
                t["path"] = json!(f.display().to_string());
            }
            if t.get("cwd").is_none() {
                t["cwd"] = json!(format!("C:\\proj\\{}", t.get("cwdName").and_then(Value::as_str).unwrap_or("demo")));
            }
            if t.get("updatedAt").is_none() {
                t["updatedAt"] = json!(1000);
            }
            if t.get("turns").is_none() {
                t["turns"] = json!([]);
            }
            t
        })
        .collect();
    std::fs::write(&state, json!({"login": login, "limit": limit, "threads": full}).to_string()).unwrap();
    let idx: String = full.iter().filter(|t| t["name"].is_string()).map(|t| json!({"id": t["id"], "thread_name": t["name"], "updated_at": "x"}).to_string() + "\n").collect();
    std::fs::write(home.join("session_index.jsonl"), idx).unwrap();
    for id in open {
        std::fs::write(home.join("thread-writer-locks").join(format!("{id}.lock")), "").unwrap();
    }
    let mut pairs: Vec<(&str, String)> = vec![
        ("CODEX_HOME", home.display().to_string()),
        ("IRORI_CODEX_SCRIPT", fake("fake-codex.mjs")),
        ("FAKE_CODEX_STATE", state.display().to_string()),
        ("FAKE_CODEX_CALLS", calls.display().to_string()),
        ("IRORI_CODEX_LOCK_MODE", "exists".into()),
        ("IRORI_CODEX_POLL_MS", "50".into()),
        ("IRORI_CODEX_HEALTH_TTL_MS", "10".into()),
        ("FAKE_CODEX_REPLY_MS", "50".into()),
    ];
    pairs.extend(extra.iter().map(|(k, v)| (*k, v.to_string())));
    let refs: Vec<(&str, &str)> = pairs.iter().map(|(k, v)| (*k, v.as_str())).collect();
    Cx { env: eenv(&refs), dir: base.to_path_buf(), state, calls }
}

impl Cx {
    fn calls(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.calls).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }
    fn queues(&self) -> Vec<Value> {
        self.calls().into_iter().filter(|c| c["cmd"] == "queue").collect()
    }
    fn message(q: &Value) -> String {
        q["argv"].as_array().unwrap().iter().filter_map(Value::as_str).find(|a| a.starts_with("--message=")).unwrap()["--message=".len()..].to_string()
    }
    fn set_state(&self, f: impl FnOnce(&mut Value)) {
        let mut s: Value = serde_json::from_str(&std::fs::read_to_string(&self.state).unwrap()).unwrap();
        f(&mut s);
        std::fs::write(&self.state, s.to_string()).unwrap();
    }
}

async fn codex_eh(cx: &Cx, claude: &[(&str, &str)]) -> EH {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    for (i, (n, st)) in claude.iter().enumerate() {
        put_session(sessions.path(), 5000 + i as u32, n, st, 100 + i as u64);
    }
    let sink = Arc::new(FakeSink::default());
    let (core, set, rx, notices, logs) = boot(&fr, work.path(), home.path(), sessions.path(), sink.clone(), "codex", &cx.env).await;
    EH { core, fr, work, home, sessions, sink, set, rx, notices, logs, spec: "codex".into(), env: cx.env.clone() }
}

fn threads() -> Vec<Value> {
    vec![
        json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000}),
        json!({"id": CB, "name": "視窗乙", "cwdName": "proj-b", "updatedAt": 2000, "turns": [{"id": "old", "status": "inProgress", "completedAt": null, "items": [{"type": "userMessage", "content": [{"type": "text", "text": "忙著"}]}]}]}),
        json!({"id": CC, "name": null, "updatedAt": 1000}),
        json!({"id": "00000000-0000-7000-8000-000000000004", "name": "子代理", "parentThreadId": CA, "updatedAt": 500}),
        json!({"id": "00000000-0000-7000-8000-000000000005", "name": "已關閉", "updatedAt": 100}),
    ]
}
const OPEN: [&str; 4] = [CA, CB, CC, "00000000-0000-7000-8000-000000000004"];

#[tokio::test]
async fn codex_名單_有名字且正被開著的視窗_忙碌是最後一個_turn_沒結束_排除沒名字_子代理_已關閉() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[]);
    let h = codex_eh(&cx, &[]).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    let names: std::collections::BTreeSet<String> = agents.iter().filter(|a| a["engine"] == "codex").map(|a| a["name"].as_str().unwrap().to_string()).collect();
    assert_eq!(names, ["視窗乙".to_string(), "視窗甲".to_string()].into_iter().collect());
    assert!(agents.contains(&json!({"name":"視窗甲","status":"idle","cwd_label":"proj-a","engine":"codex"})), "{agents:?}");
    // 在忙的 codex 視窗帶最後活動時間（E4 #397）
    let mut b = agents.iter().find(|a| a["name"] == "視窗乙").cloned().unwrap();
    assert!(b.as_object_mut().unwrap().remove("active_at").is_some_and(|t| t.is_u64()), "{agents:?}");
    assert_eq!(b, json!({"name":"視窗乙","status":"busy","cwd_label":"proj-b","engine":"codex"}));
    // 全程不 resume thread（resume 會讓收發室變成持有者，搶走使用者視窗的佇列）
    assert!(cx.calls().iter().all(|c| c["method"] != "thread/resume"));
    // 夥伴同步帶 thread id 當 session 編號
    let ps = without_ids(&h.fr.st.lock().unwrap().partner_posts);
    assert!(ps.last().unwrap()["windows"].as_array().unwrap().contains(&json!({"name":"視窗甲","engine":"codex","session_id":CA})), "{ps:?}");
}

#[tokio::test]
async fn codex_轉交_先_sent_再回覆_佇列收到原信全文加編號標記_抬頭_engine_codex_回覆原樣寄回() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "好的，已處理完畢")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請看一下 -- 這個")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let q = cx.queues();
    assert_eq!(q.len(), 1);
    assert_eq!(q[0]["argv"][2], CA, "對準 thread id");
    let m = Cx::message(&q[0]);
    assert!(m.starts_with("[RELAY 來信] trust=member from=W/W-政策 to=視窗甲 "), "{m}");
    assert!(m.contains("engine=codex reply=yes") && m.contains("請看一下 -- 這個"), "{m}");
    assert!(m.contains(&format!("asn-mail:{}", uid(1))) && m.contains("最終回覆會由收發室自動寄回"), "{m}");
    assert!(m.contains("你與收發室的往來記錄在"), "Codex 視窗讀得到檔案：附往來記錄路徑");
    let s = h.fr.sent();
    assert_eq!((s[0]["body"].as_str(), s[0]["reply_to"].as_str(), s[0]["from_agent"].as_str()), (Some("好的，已處理完畢"), Some(uid(1).as_str()), Some("視窗甲")));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn codex_兩封連續送進同一個視窗_各自對應各自的回覆_不串不重複() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "ok")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.fr.put(to_agent(1, "視窗甲", "甲"));
    h.fr.put(to_agent(2, "視窗甲", "乙"));
    h.core.pull("test", now()).await;
    h.wait("兩封回覆", |h| h.fr.sent().len() == 2).await;
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    let s = h.fr.sent();
    assert_eq!(s.len(), 2, "不重複");
    let mut ids: Vec<&str> = s.iter().map(|x| x["reply_to"].as_str().unwrap()).collect();
    ids.sort();
    assert_eq!(ids, vec![uid(1), uid(2)]);
}

#[tokio::test]
async fn codex_回覆時機_turn_沒結束就一直沒有回覆_結束後才回() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    assert!(h.fr.sent().is_empty(), "還在忙：沒有回覆");
    cx.set_state(|s| {
        let t = s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap();
        t["status"] = json!("completed");
        t["completedAt"] = json!(9);
        t["items"].as_array_mut().unwrap().push(json!({"type": "agentMessage", "text": "完成了", "phase": "final_answer"}));
    });
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(h.fr.sent()[0]["body"], "完成了");
}

#[tokio::test]
async fn codex_轉交失敗_找不到視窗_佇列指令失敗_信太長_都有明確原因_不會無聲() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_QUEUE_FAIL", "boom queue"), ("IRORI_CODEX_MAX_MAIL_CHARS", "300")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("佇列失敗", |h| h.bodies().iter().any(|b| b.contains("排進 Codex 佇列失敗：boom queue"))).await;
    h.put_pull(to_agent(2, "視窗甲", &"長".repeat(400))).await;
    h.wait("太長", |h| h.bodies().iter().any(|b| b.contains("信太長"))).await;
    // 視窗關閉：鎖檔不見
    std::fs::remove_file(std::path::Path::new(&cx.env.iter().find(|(k, _)| k == "CODEX_HOME").unwrap().1).join("thread-writer-locks").join(format!("{CA}.lock"))).unwrap();
    h.put_pull(to_agent(3, "視窗甲", "y")).await;
    h.wait("已關閉", |h| h.bodies().iter().any(|b| b.contains("已關閉") || b.contains("找不到開著的 Codex 視窗"))).await;
    assert_eq!(cx.queues().len(), 1, "只有第一封（佇列指令失敗那封）試過進佇列；太長與已關閉的信根本沒送出");
}

#[tokio::test]
async fn codex_沒登入_額度用完_名單標示_轉交明確失敗() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, false, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    let a = h.last_roster()["agents"].as_array().unwrap().clone();
    assert!(a.iter().any(|x| x["name"] == "視窗甲" && x["status"] == "login-required"), "{a:?}");
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("登入失敗說明", |h| h.bodies().iter().any(|b| b.contains("還沒登入 ChatGPT"))).await;
    assert!(cx.queues().is_empty());
    cx.set_state(|s| {
        s["login"] = json!(true);
        s["limit"] = json!(true);
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let a = h.last_roster()["agents"].as_array().unwrap().clone();
    assert!(a.iter().any(|x| x["name"] == "視窗甲" && x["status"] == "limit"), "{a:?}");
    h.put_pull(to_agent(2, "視窗甲", "x")).await;
    h.wait("額度失敗說明", |h| h.bodies().iter().any(|b| b.contains("Codex 額度用完了"))).await;
    // 恢復後名單回到 idle
    cx.set_state(|s| s["limit"] = json!(false));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let a = h.last_roster()["agents"].as_array().unwrap().clone();
    assert!(a.iter().any(|x| x["name"] == "視窗甲" && x["status"] == "idle"), "{a:?}");
}

#[tokio::test]
async fn codex_turn_失敗_額度在處理中用完_回報原因() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "fail")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("失敗原因", |h| h.bodies().iter().any(|b| b.contains("轉交給 視窗甲 失敗：Codex 額度用完了"))).await;
}

#[tokio::test]
async fn codex_安全閘門_完全存取沙盒不轉外部來信_讀不到權限也不轉_env_放行才轉() {
    let d = tempfile::tempdir().unwrap();
    let full = d.path().join("full.jsonl");
    std::fs::write(&full, "{\"type\":\"turn_context\",\"payload\":{\"approval_policy\":\"on-request\",\"sandbox_policy\":{\"type\":\"read-only\"}}}\n{\"type\":\"turn_context\",\"payload\":{\"approval_policy\":\"never\",\"sandbox_policy\":{\"type\":\"danger-full-access\"}}}\n").unwrap();
    let th = vec![json!({"id": CA, "name": "視窗甲", "path": full.display().to_string()}), json!({"id": CB, "name": "視窗乙", "path": d.path().join("nope.jsonl").display().to_string()})];
    let cx = codex_fx(d.path(), th.clone(), &[CA, CB], true, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("完全存取", |h| h.bodies().iter().any(|b| b.contains("完全存取"))).await;
    h.put_pull(to_agent(2, "視窗乙", "x")).await;
    h.wait("讀不到權限", |h| h.bodies().iter().any(|b| b.contains("讀不到 Codex 視窗「視窗乙」的權限設定"))).await;
    assert!(cx.queues().is_empty(), "fail-closed：都沒有進佇列");
    let d2 = tempfile::tempdir().unwrap();
    std::fs::write(d2.path().join("full.jsonl"), std::fs::read(&full).unwrap()).unwrap();
    let th2 = vec![json!({"id": CA, "name": "視窗甲", "path": d2.path().join("full.jsonl").display().to_string()})];
    let cx2 = codex_fx(d2.path(), th2, &[CA], true, false, &[("IRORI_CODEX_ALLOW_FULL_ACCESS", "1")]);
    let mut h2 = codex_eh(&cx2, &[]).await;
    h2.put_pull(to_agent(1, "視窗甲", "x")).await;
    h2.wait("放行後回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(cx2.queues().len(), 1);
}

#[tokio::test]
async fn codex_不可用_版本太舊_名單不列_deliver_同步失敗() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_VERSION", "0.100.0")]);
    let h = codex_eh(&cx, &[]).await;
    assert!(h.last_roster()["agents"].as_array().unwrap().iter().all(|a| a["engine"] != "codex"));
    assert!(h.log_text().contains("比已驗證的最低版本"), "{}", h.log_text());
    // 引擎本身：deliver 同步 throw（橋把信留在 inbox）
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let ctx = EngineCtx { log: Arc::new(|_| {}), work_dir: d.path().to_path_buf(), home: d.path().to_path_buf(), agents_file: d.path().join("a.json"), env: Arc::new(cx.env.clone()), events: tx, notify: Arc::new(|_| {}), pids: PidBook::new(d.path()), data_dir: None, handoff_dir: None };
    let e = engines::codex::CodexEngine::new(ctx);
    e.probe().await;
    assert!(!e.usable());
    assert!(engines::Engine::deliver(&e, "id", "視窗甲", "x").unwrap_err().contains("codex 不可用"));
    assert_eq!(cx.dir, d.path());
}

// ================================================================================================
// 三種引擎共存、整條路徑
// ================================================================================================

#[tokio::test]
async fn 共存_名單同時有_claude_gemini_codex_各走各的路_抬頭_engine_用名單上的名稱() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "codex 說好")]);
    // Gemini 設定放進同一組環境（兩個引擎同時載入）
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session(sessions.path(), 5001, "T-甲", "idle", 1);
    std::fs::write(work.path().join("agents.json"), json!({"workers": [worker("Gemini", "acp", json!({}))]}).to_string()).unwrap();
    let sink = Arc::new(FakeSink::default());
    let (core, set, rx, notices, logs) = boot(&fr, work.path(), home.path(), sessions.path(), sink.clone(), "acp,codex", &cx.env).await;
    let mut h = EH { core, fr, work, home, sessions, sink, set, rx, notices, logs, spec: "acp,codex".into(), env: cx.env.clone() };
    let a = h.last_roster()["agents"].as_array().unwrap().clone();
    let eng = |n: &str| a.iter().find(|x| x["name"] == n).map(|x| x["engine"].as_str().unwrap().to_string());
    assert_eq!((eng("T-甲"), eng("Gemini"), eng("視窗甲")), (Some("claude".into()), Some("gemini".into()), Some("codex".into())));
    h.fr.put(to_agent(1, "T-甲", "給 Claude"));
    h.fr.put(to_agent(2, "Gemini", "給 Gemini"));
    h.fr.put(to_agent(3, "視窗甲", "給 Codex"));
    h.core.pull("test", now()).await;
    let said = h.sink.said.lock().unwrap().clone();
    assert_eq!(said.len(), 1, "只有給 Claude 的信走收發室 worker");
    assert!(said[0].contains("engine=claude") && said[0].contains("給 Claude"));
    h.wait("Gemini 與 Codex 回覆", |h| h.fr.sent().len() == 2).await;
    let s = h.fr.sent();
    assert!(s.iter().any(|m| m["from_agent"] == "Gemini" && m["body"].as_str().unwrap().contains("收到：給 Gemini")), "{s:?}");
    assert!(s.iter().any(|m| m["from_agent"] == "視窗甲" && m["body"] == "codex 說好"), "{s:?}");
    assert!(Cx::message(&cx.queues()[0]).contains("engine=codex"));
    // Claude 的信仍在等 SENT；回報後照舊 ack
    worker_ok(&mut h.core, &uid(1), now()).await;
    assert!(h.fr.acked().contains(&uid(1)));
}

#[tokio::test]
async fn 共存_沒指定收件人的信不丟給最近有動作的_codex_視窗_也不給_gemini() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "代收了")]);
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    std::fs::write(work.path().join("agents.json"), json!({"workers": [worker("Gemini", "acp", json!({}))]}).to_string()).unwrap();
    let sink = Arc::new(FakeSink::default());
    let (core, set, rx, notices, logs) = boot(&fr, work.path(), home.path(), sessions.path(), sink.clone(), "acp,codex", &cx.env).await;
    let mut h = EH { core, fr, work, home, sessions, sink, set, rx, notices, logs, spec: "acp,codex".into(), env: cx.env.clone() };
    h.put_pull(mail(1, json!({"to_agent": null}))).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert!(cx.queues().is_empty(), "沒指定收件人：不能丟給最近有動作的 Codex 視窗");
    assert!(h.core.relay.unaddressed_ids().contains(&uid(1)) && !h.fr.acked().contains(&uid(1)), "交給本人、不 ack");
}

#[test]
fn 整條路徑_start_接上引擎_信送進_gemini_回覆寄回_結束時只關記下的子程序() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    std::fs::write(work.path().join("agents.json"), json!({"workers": [worker("Gemini", "acp", json!({}))]}).to_string()).unwrap();
    put_session(sessions.path(), std::process::id(), "T-乙", "idle", 1);
    fr.put(to_agent(1, "Gemini", "整條路徑"));
    let record = work.path().join("record.jsonl");
    let mut c = cfg(work.path(), sessions.path());
    c.claude_bin = std::env::current_exe().unwrap().display().to_string();
    c.claude_pre = ["--exact", "bridge::tests::fake_claude_child", "--nocapture", "--"].iter().map(|s| s.to_string()).collect();
    c.extra_env = vec![("ASN_FAKE_CLAUDE".into(), "1".into()), ("FAKE_RECORD".into(), record.display().to_string())];
    c.poll_ms = 100;
    c.roster_ms = 100;
    c.tick_ms = 100;
    c.engines = Some("acp".into());
    c.agents_file = work.path().join("agents.json");
    c.home = home.path().to_path_buf();
    c.engine_env = eenv(&[]);
    c.engine_refresh_ms = 200;
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    crate::rt::block_on(async {
        let run = super::super::start(c, relay, None).expect("內建橋啟動");
        let t0 = std::time::Instant::now();
        while fr.sent().is_empty() && t0.elapsed() < std::time::Duration::from_secs(60) {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        // 寄回之後才 ack、名單也是隨後才回報：機器忙時這幾件事會晚一點，等到都到了（最多 10 秒）再檢查
        let t1 = std::time::Instant::now();
        while (fr.acked().is_empty() || !fr.rosters().iter().any(|r| r["agents"].as_array().is_some_and(|a| a.iter().any(|a| a["name"] == "Gemini"))))
            && t1.elapsed() < std::time::Duration::from_secs(10)
        {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let log = run.log.recent().join("\n");
        let s = fr.sent();
        assert!(!s.is_empty(), "沒有回覆\n{log}");
        assert_eq!((s[0]["from_agent"].as_str(), s[0]["reply_to"].as_str()), (Some("Gemini"), Some(uid(1).as_str())), "{log}");
        assert!(s[0]["body"].as_str().unwrap().contains("收到：整條路徑"));
        assert_eq!(fr.acked(), vec![uid(1)]);
        assert!(fr.rosters().iter().any(|r| r["agents"].as_array().unwrap().iter().any(|a| a["name"] == "Gemini" && a["engine"] == "gemini")), "名單回報帶 Gemini");
        let pids: Vec<u32> = std::fs::read_to_string(work.path().join("engine.pids")).unwrap().lines().filter_map(|l| l.parse().ok()).collect();
        assert_eq!(pids.len(), 1);
        run.stop();
        for _ in 0..80 {
            if !crate::heartbeat::pid_alive(pids[0]) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(!crate::heartbeat::pid_alive(pids[0]), "結束時 Gemini 子程序被關掉");
    });
}

// ================================================================================================
// 遠端管理 ACP 工作者：詳情、重開、換班接手（真的啟動假的工作者程序）
// ================================================================================================

async fn wait_pid(admin: &ByShown, name: &str, f: impl Fn(u64) -> bool) -> u64 {
    for _ in 0..600 {
        if let Some(i) = admin.info(name) {
            let pid = i["pid"].as_u64().unwrap_or(0);
            if i["process_running"] == true && f(pid) {
                return pid;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("等不到工作者程序");
}

/// 等舊程序真的結束（最多 10 秒）。停驅動是非同步的：先關 stdin 讓它收尾，1.5 秒後才強制結束（rpc.rs 的 stop），
/// 新程序起來時舊的可能還在收尾；機器忙時更久。不能在新 pid 一出現就斷言舊的已死（#994）
async fn wait_dead(pid: u64, what: &str) {
    for _ in 0..200 {
        if !crate::heartbeat::pid_alive(pid as u32) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("{what}：pid={pid} 10 秒後還活著");
}

#[tokio::test]
async fn acp_遠端管理_詳情_重開只結束記在帳本的程序且對話保留_換班接手開新對話並附接班說明() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({ "model": "gemini-2.5-pro" }))])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[("T-甲", "idle")]).await;
    let admin = ByShown(h.set.acp_admin().expect("有載入 ACP 引擎"));
    assert!(admin.has_worker("Gemini") && !admin.has_worker("T-甲"), "只認收發室管理的工作者");
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let pid1 = wait_pid(&admin, "Gemini", |_| true).await;
    let info = admin.info("Gemini").unwrap();
    assert_eq!((info["engine"].as_str(), info["model"].as_str(), info["kind"].as_str()), (Some("gemini"), Some("gemini-2.5-pro"), Some("acp")));
    assert_eq!((info["has_session"].clone(), info["load_session"].clone(), info["process_running"].clone()), (json!(true), json!(true), json!(true)));
    assert_eq!(info["permissions"], json!({ "read": "allow", "write": "allow", "execute": "allow", "network": "allow" }), "預設開放讀寫執行（讀取只擋敏感位置，寫檔限工作資料夾）");
    assert_eq!(info["cwd"].as_str().map(|c| c.ends_with("Gemini")), Some(true), "{info}");
    let before = std::fs::read_to_string(h.work.path().join("engine.pids")).unwrap();
    assert!(before.lines().any(|l| l.trim() == pid1.to_string()), "帳本記著這個 pid");
    // 重開：結束的就是帳本上的那個 pid，之後起新的，對話接續
    let r = admin.restart("Gemini").unwrap();
    assert_eq!(r["pid"].as_u64(), Some(pid1));
    let pid2 = wait_pid(&admin, "Gemini", |p| p != pid1).await;
    wait_dead(pid1, "舊程序真的結束了").await;
    h.put_pull(to_agent(2, "Gemini", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第2輪]") && !h.bodies()[1].contains("含說明"), "重開後接續同一段對話：{}", h.bodies()[1]);
    let sid1 = session_of(&h, "wid-Gemini");
    // 換班接手：清掉對話、結束程序、開新的；第一則提示附接班說明（含使用者補的話）
    let r = admin.handover("Gemini", "別動資料庫").unwrap();
    assert_eq!((r["pid"].as_u64(), r["handoff_done"].clone()), (Some(pid2), json!(false)));
    wait_pid(&admin, "Gemini", |p| p != pid2).await;
    wait_dead(pid2, "換班接手後舊程序真的結束了").await;
    h.put_pull(to_agent(3, "Gemini", "three")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("[第1輪 含說明 接班]"), "新對話、第一則是接班說明：{}", h.bodies()[2]);
    let sid2 = session_of(&h, "wid-Gemini");
    assert_ne!(sid1, sid2, "對話編號換了");
    // 接班說明只在新對話的第一輪：第二輪不再附
    h.put_pull(to_agent(4, "Gemini", "four")).await;
    h.wait("回覆4", |h| h.fr.sent().len() == 4).await;
    assert!(h.bodies()[3].contains("[第2輪]") && !h.bodies()[3].contains("接班"), "{}", h.bodies()[3]);
    // Claude 視窗名字不是工作者
    assert!(admin.restart("T-甲").is_err() && admin.handover("T-甲", "").is_err() && admin.info("T-甲").is_none());
}

#[tokio::test]
async fn acp_遠端管理_正在處理信件時不重開_不換手_程序沒被碰() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Gemini", "@@SLEEP")).await;
    h.wait("已轉交", |h| bridge_log(h).contains("ack when the turn ends")).await;
    let pid = wait_pid(&admin, "Gemini", |_| true).await;
    for _ in 0..100 {
        if admin.info("Gemini").unwrap()["status"] == "busy" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    let e = admin.restart("Gemini").unwrap_err();
    assert!(e.contains("處理信件"), "{e}");
    assert!(admin.handover("Gemini", "").unwrap_err().contains("處理信件"));
    assert!(crate::heartbeat::pid_alive(pid as u32), "程序沒被結束");
}

#[tokio::test]
async fn acp_遠端管理_關閉只結束帳本上的程序_名單標已停止_不收信_重開恢復() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let pid = wait_pid(&admin, "Gemini", |_| true).await;
    let r = admin.stop("Gemini").unwrap();
    assert_eq!((r["pid"].as_u64(), r["stopped"].clone()), (Some(pid), json!(true)));
    for _ in 0..100 {
        if !crate::heartbeat::pid_alive(pid as u32) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!crate::heartbeat::pid_alive(pid as u32), "程序真的結束了");
    h.set.refresh_all().await;
    let st = |h: &EH| h.set.windows().iter().find(|w| w.name == "Gemini").and_then(|w| w.status.clone());
    assert_eq!(st(&h).as_deref(), Some("stopped"), "關閉後留在名單、狀態是已停止（0.2 B3），才點得到重開");
    assert_eq!(admin.info("Gemini").unwrap()["status"], json!("stopped"));
    assert!(admin.stop("Gemini").unwrap_err().contains("已經關閉"));
    h.put_pull(to_agent(2, "Gemini", "two")).await;
    h.wait("失敗通知", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("已被關閉") && h.bodies()[1].contains("重開") && !h.bodies()[1].contains("[第2輪"), "關閉後不處理信，寄件人收到說明：{}", h.bodies()[1]);
    // 重開恢復
    admin.restart("Gemini").unwrap();
    wait_pid(&admin, "Gemini", |_| true).await;
    h.set.refresh_all().await;
    assert_eq!(st(&h).as_deref(), Some("idle"), "重開後狀態回到正常");
    h.put_pull(to_agent(3, "Gemini", "three")).await;
    h.wait("回覆", |h| h.fr.sent().len() == 3).await;
}

#[tokio::test]
async fn agy_遠端管理_重開保留對話_換班接手換新對話() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Gemini", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let info = admin.info("Gemini").unwrap();
    assert_eq!((info["has_session"].clone(), info["load_session"].clone()), (json!(true), json!(true)));
    // 回信寄出後工作者還在收尾（狀態仍是忙碌），這時重開／換班會被拒絕「工作者正在處理信件」：先等它閒下來（#994）
    wait_not_busy(&admin, "Gemini").await;
    admin.restart("Gemini").unwrap();
    h.put_pull(to_agent(2, "Gemini", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第2輪 full"), "{}", h.bodies()[1]);
    wait_not_busy(&admin, "Gemini").await;
    admin.handover("Gemini", "").unwrap();
    h.put_pull(to_agent(3, "Gemini", "三")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("[第1輪 full 含說明"), "{}", h.bodies()[2]);
}

// ================================================================================================
// 切換模型（B4 #420）：Grok（標準 ACP）用原生 session/set_model；agy 換模型後帶同一段對話重開。選好的照固定編號鍵記下（#2479）
// ================================================================================================

async fn set_model_blocking(admin: &ByShown, name: &str, model: &str) -> Result<Value, String> {
    let (a, n, m) = (admin.clone(), name.to_string(), model.to_string());
    tokio::task::spawn_blocking(move || a.set_model(&n, &m)).await.unwrap()
}

/// 型號紀錄檔的內容（沒有檔就是空字串）
fn models_text(h: &EH) -> String {
    std::fs::read_to_string(h.work.path().join(engines::acp_models::MODELS_FILE)).unwrap_or_default()
}

fn recorded_models(h: &EH) -> Value {
    serde_json::from_str(&models_text(h)).unwrap_or(Value::Null)
}

#[tokio::test]
async fn acp_切換模型_原生切換不重開_下一輪用新模型_對話接續_記下來_重開asn照新模型() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.7,grok-4.6"), ("FAKE_ACP_STATE", &st)], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Grok", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("模型=grok-4.7"), "{}", h.bodies()[0]);
    assert_eq!(admin.info("Grok").unwrap()["model"], json!("grok-4.7"), "沒指定時顯示 agent 說的目前模型");
    let pid = wait_pid(&admin, "Grok", |_| true).await;
    let r = set_model_blocking(&admin, "Grok", "grok-4.6").await.unwrap();
    assert_eq!((r["pid"].as_u64(), r["restarted"].clone(), r["saved"].clone()), (Some(pid), json!(false), json!(true)));
    assert_eq!(recorded_models(&h)["models"]["wid-Grok"], json!("grok-4.6"), "照固定編號鍵記");
    assert_eq!(admin.info("Grok").unwrap()["model"], json!("grok-4.6"));
    h.put_pull(to_agent(2, "Grok", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("第2輪") && h.bodies()[1].contains("模型=grok-4.6"), "同一段對話、用新模型：{}", h.bodies()[1]);
    assert_eq!(wait_pid(&admin, "Grok", |_| true).await, pid, "沒有重開");
    // 名單顯示實際生效的模型
    h.set.refresh_all().await;
    assert_eq!(h.set.windows().iter().find(|w| w.name == "Grok").and_then(|w| w.model.clone()).as_deref(), Some("grok-4.6"));
    // 重開 ASN：記下的模型在 session/new 之後補一次 set_model
    h.restart().await;
    h.put_pull(to_agent(3, "Grok", "三")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("模型=grok-4.6"), "重開後照新模型：{}", h.bodies()[2]);
    assert!(h.log_text().contains("已套用記下的模型 grok-4.6"), "{}", h.log_text());
}

#[tokio::test]
async fn acp_切換模型_清單外的被拒絕並列出可選的_不合法的代號被拒_沒列模型的不能切() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.7,grok-4.6")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    let e = set_model_blocking(&admin, "Grok", "grok-9").await.unwrap_err();
    assert!(e.contains("不在這個工作者可選的模型裡") && e.contains("grok-4.7、grok-4.6"), "{e}");
    for bad in ["-x", "a b", "a/b", ""] {
        assert!(set_model_blocking(&admin, "Grok", bad).await.unwrap_err().contains("只能用英數"), "{bad}");
    }
    assert!(!h.work.path().join(engines::acp_models::MODELS_FILE).exists(), "被拒絕時不記");
    h.put_pull(to_agent(1, "Grok", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("模型=grok-4.7"), "模型沒變：{}", h.bodies()[0]);
    // agent 沒列出模型：不能從這裡切
    let h2 = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin2 = ByShown(h2.set.acp_admin().unwrap());
    wait_pid(&admin2, "Gemini", |_| true).await;
    assert!(set_model_blocking(&admin2, "Gemini", "x1").await.unwrap_err().contains("沒有列出可選的模型"));
}

#[tokio::test]
async fn acp_記下的模型檔壞了_照原設定啟動並記log_記下的模型不在清單裡_跳過照預設跑() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.7,grok-4.6")], "acp", &[]).await;
    std::fs::write(h.work.path().join(engines::acp_models::MODELS_FILE), "{壞掉").unwrap();
    h.restart().await;
    h.put_pull(to_agent(1, "Grok", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("模型=grok-4.7"), "照原設定啟動：{}", h.bodies()[0]);
    assert!(h.log_text().contains("記下的模型讀不懂，照原設定啟動"), "{}", h.log_text());
    std::fs::write(h.work.path().join(engines::acp_models::MODELS_FILE), r#"{"version":1,"models":{"wid-Grok":"grok-0"}}"#).unwrap();
    h.restart().await;
    h.put_pull(to_agent(2, "Grok", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("模型=grok-4.7"), "{}", h.bodies()[1]);
    assert!(h.log_text().contains("記下的模型 grok-0 不在這個 agent 列出的可選模型裡，照預設跑"), "{}", h.log_text());
}

#[tokio::test]
async fn agy_切換模型_比對agy_models_帶同一段對話重開_下一輪帶新的_model_清單外拒絕() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_MODELS", "gemini-4-argon-medium,gemini-3.8-flash-high")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Gemini", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(!h.bodies()[0].contains("/gemini"), "一開始沒帶 --model：{}", h.bodies()[0]);
    let e = set_model_blocking(&admin, "Gemini", "gemini-9").await.unwrap_err();
    assert!(e.contains("不在這個工作者可選的模型裡") && e.contains("gemini-4-argon-medium"), "{e}");
    let pid = wait_pid(&admin, "Gemini", |_| true).await;
    let r = set_model_blocking(&admin, "Gemini", "gemini-3.8-flash-high").await.unwrap();
    assert_eq!((r["pid"].as_u64(), r["restarted"].clone(), r["saved"].clone()), (Some(pid), json!(true), json!(true)));
    assert_eq!(recorded_models(&h)["models"]["wid-Gemini"], json!("gemini-3.8-flash-high"));
    h.put_pull(to_agent(2, "Gemini", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第2輪 full/gemini-3.8-flash-high"), "同一段對話、帶新的 --model：{}", h.bodies()[1]);
    assert_ne!(wait_pid(&admin, "Gemini", |_| true).await, pid, "重開過");
    assert_eq!(admin.info("Gemini").unwrap()["model"], json!("gemini-3.8-flash-high"));
}

#[tokio::test]
async fn acp_切換模型_處理信件中直接拒絕不排隊_不記下來() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.7,grok-4.6")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    h.put_pull(to_agent(1, "Grok", "@@SLEEP")).await;
    for _ in 0..600 {
        if admin.info("Grok").unwrap()["status"] == json!("busy") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    assert_eq!(admin.info("Grok").unwrap()["status"], json!("busy"));
    assert!(set_model_blocking(&admin, "Grok", "grok-4.6").await.unwrap_err().contains("正在處理信件，等它做完再試"));
    assert!(!h.work.path().join(engines::acp_models::MODELS_FILE).exists());
}

// ================================================================================================
// 移除這個夥伴（B3）：只移除「開新夥伴」與接手開出來的；寫在 agents.json 的回說明、不改檔。工作資料夾的檔案留著
// ================================================================================================

async fn remove_blocking(admin: &ByShown, name: &str) -> Result<Value, String> {
    let (a, n) = (admin.clone(), name.to_string());
    tokio::task::spawn_blocking(move || a.remove(&n)).await.unwrap()
}

#[tokio::test]
async fn acp_移除_寫在agents_json的拒絕並說明_不改檔_工作者照常() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "Gemini", |_| true).await;
    let before = std::fs::read_to_string(h.work.path().join("agents.json")).unwrap();
    let e = remove_blocking(&admin, "Gemini").await.unwrap_err();
    assert!(e.contains("另外設定的") && e.contains("告訴管理者") && !e.contains("agents.json"), "{e}");
    assert_eq!(std::fs::read_to_string(h.work.path().join("agents.json")).unwrap(), before, "設定檔一個字都沒改");
    assert_eq!(wait_pid(&admin, "Gemini", |_| true).await, pid, "程序沒被結束");
    h.put_pull(to_agent(1, "Gemini", "一")).await;
    h.wait("回覆", |h| h.fr.sent().len() == 1).await;
}

#[tokio::test]
async fn acp_移除_名冊裡的工作者_結束程序_刪名冊與記下的模型_名單看不到_同名新夥伴不繼承模型_工作資料夾留著() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1"), ("FAKE_ACP_MODELS", "grok-4.7,grok-4.6")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(cwd.join("筆記.md"), "留著").unwrap();
    let name = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap()["name"].as_str().unwrap().to_string();
    let pid = wait_pid(&admin, &name, |_| true).await;
    set_model_blocking(&admin, &name, "grok-4.6").await.unwrap();
    let key = adopted_key(&h);
    assert_eq!(recorded_models(&h)["models"][&key], json!("grok-4.6"));
    let r = remove_blocking(&admin, &name).await.unwrap();
    assert_eq!((r["pid"].as_u64(), r["removed"].clone()), (Some(pid), json!(true)));
    for _ in 0..100 {
        if !crate::heartbeat::pid_alive(pid as u32) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!crate::heartbeat::pid_alive(pid as u32), "程序真的結束了");
    assert!(!admin.has_worker(&name), "工作者清單拿掉了");
    h.set.refresh_all().await;
    assert!(h.set.windows().iter().all(|w| w.name != name), "名單上看不到");
    assert!(engines::acp_admin::read_adopted(&h.work.path().join("acp-adopted.json")).is_empty(), "接手名冊刪掉了");
    assert!(recorded_models(&h)["models"].get(&key).is_none(), "記下的模型刪掉了");
    assert_eq!(std::fs::read_to_string(cwd.join("筆記.md")).unwrap(), "留著", "工作資料夾的檔案留著");
    assert!(h.set.windows().iter().any(|w| w.name == "Grok"), "其他工作者不動");
    // 同名的新夥伴（再接手一次同一個資料夾）用預設模型，不繼承舊的
    let again = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap();
    assert_eq!(again["name"].as_str(), Some(name.as_str()));
    wait_pid(&admin, &name, |_| true).await;
    assert_eq!(admin.info(&name).unwrap()["model"], json!("grok-4.7"), "沒有繼承移除前記下的模型");
    // 重開 ASN 後，被移除的不會回來（只回來重新接手的那一個）
    remove_blocking(&admin, &name).await.unwrap();
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert!(!admin.has_worker(&name), "移除後重開 ASN 也不會回來");
}

#[tokio::test]
async fn acp_移除_處理信件中拒絕_什麼都不動() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let name = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap()["name"].as_str().unwrap().to_string();
    wait_pid(&admin, &name, |_| true).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(1, &name, "@@SLEEP")).await;
    for _ in 0..600 {
        if admin.info(&name).unwrap()["status"] == json!("busy") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    assert!(remove_blocking(&admin, &name).await.unwrap_err().contains("正在處理信件"));
    assert!(admin.has_worker(&name));
    assert_eq!(engines::acp_admin::read_adopted(&h.work.path().join("acp-adopted.json")).len(), 1, "名冊沒動");
}

// ================================================================================================
// 接手使用者自己在終端機開的 grok：專屬工作者用 session/load 載入同一段對話（假的 ACP 程式，不啟動真的 grok）
// ================================================================================================

fn grok_base() -> Value {
    worker("Grok", "acp", json!({ "roster_engine": "grok", "permissions": { "write": "allow", "execute": "deny" } }))
}

async fn adopt_blocking(admin: &ByShown, sid: &str, cwd: &str) -> Result<Value, String> {
    let (a, sid, cwd) = (admin.clone(), sid.to_string(), cwd.to_string());
    tokio::task::spawn_blocking(move || a.adopt(&sid, &cwd)).await.unwrap()
}

#[tokio::test]
async fn acp_接手_專屬工作者載入既有對話_信接在同一段後面_名單有名字_重啟後建回來() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().expect("有載入 ACP 引擎"));
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let r = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap();
    assert_eq!((r["kind"].as_str(), r["name"].as_str(), r["already"].clone()), (Some("adopt"), Some("grok-接手-專案"), json!(false)));
    // 名單：新工作者以名字出現，引擎標 grok；既有的 Grok 工作者不動
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    assert!(agents.iter().any(|a| a["name"] == "grok-接手-專案" && a["engine"] == "grok"), "{agents:?}");
    assert!(agents.iter().any(|a| a["name"] == "Grok"), "{agents:?}");
    // 信接在同一段對話後面：假 agent 的輪數從 2 繼續，是第 3 輪（沒有開新對話）；第一輪附開場說明與接手說明
    h.put_pull(to_agent(1, "grok-接手-專案", "你好")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("[第3輪 含說明]"), "{}", h.bodies()[0]);
    assert_eq!(h.fr.sent()[0]["from_agent"].as_str(), Some("grok-接手-專案"), "回覆照一般工作者寄回");
    assert_eq!(ledger_row(&h, &adopted_key(&h))["session_id"], "sess-grok1", "帳本記著那一段對話");
    assert!(std::fs::read_to_string(h.work.path().join("acp-adopted.json")).unwrap().contains("grok-接手-專案"));
    // 再接手同一段：不重複開
    let again = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap();
    assert_eq!(again["already"], json!(true));
    // 橋重啟：專屬工作者自己建回來，繼續同一段（第 4 輪、不再附說明）
    h.restart().await;
    h.put_pull(to_agent(2, "grok-接手-專案", "再來")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第4輪]"), "{}", h.bodies()[1]);
}

/// #2479：缺固定編號鍵的手寫工作者不載入、不上名單、不做夥伴同步；寄給它的信照一般「找不到」退回
#[tokio::test]
async fn _2479_c2_舊筆不上名單不做夥伴同步_寄給它的信走一般退信() {
    let mut old = worker("舊的", "acp", json!({}));
    old.as_object_mut().unwrap().remove("worker_id");
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({})), old])), &[], "acp", &[]).await;
    let before = std::fs::read_to_string(h.work.path().join("agents.json")).unwrap();
    assert_eq!(h.set.keyless(), engines::KeylessList { removable: vec![], config: vec!["舊的".to_string()] }, "前提：認得出這一筆");
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆", |h| h.fr.sent().len() == 1 && h.fr.acked() == vec![uid(1)]).await;
    roster_now(&mut h).await;
    assert_eq!(h.set.windows().iter().map(|w| w.name.clone()).collect::<Vec<_>>(), vec!["Gemini".to_string()], "沒有載入");
    let roster = h.last_roster().to_string();
    assert!(roster.contains("Gemini") && !roster.contains("舊的"), "{roster}");
    let posts = h.fr.st.lock().unwrap().partner_posts.clone();
    assert!(posts.iter().any(|p| p.to_string().contains("Gemini")), "前提：夥伴同步有送出：{posts:?}");
    assert!(posts.iter().all(|p| !p.to_string().contains("舊的")), "{posts:?}");
    h.put_pull(to_agent(2, "舊的", "在嗎")).await;
    h.wait("退信", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("找不到名叫「舊的」的 session"), "{}", h.bodies()[1]);
    h.wait("ack", |h| h.fr.acked() == vec![uid(1), uid(2)]).await;
    assert_eq!(std::fs::read_to_string(h.work.path().join("agents.json")).unwrap(), before, "設定檔不改寫");
    h.set.stop();
}

/// #2479：舊筆清單由橋現讀放進共享狀態；畫面要求移除只在下一次定時檢查做一次，做完放開；有沒成功的亮旗標、記 log，再按可恢復；
/// 橋沒在跑時回白話錯誤
#[tokio::test]
async fn _2479_c2_橋回報舊筆清單_移除要求只做一次_失敗亮旗標可再按() {
    let h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let file = h.work.path().join("acp-partners.json");
    let rows = json!({ "version": 1, "partners": [{ "name": "開的舊", "profile": "grok", "cwd": "C:/p" }] }).to_string();
    std::fs::write(&file, &rows).unwrap();
    let state = h.core.keyless_state();
    assert_eq!(*state.list.lock().unwrap(), engines::KeylessList::default(), "前提：還沒檢查");
    h.core.keyless_tick();
    assert_eq!(state.list.lock().unwrap().removable, vec!["開的舊".to_string()]);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), rows, "沒人要求就不動檔案");
    assert!(state.act.request_retry() && !state.act.request_retry(), "連按只收一次");
    assert!(state.act.retrying());
    h.core.keyless_tick();
    assert!(!state.act.retrying() && !state.act.failing(), "做完放開按鈕");
    assert!(state.list.lock().unwrap().removable.is_empty());
    h.core.keyless_tick();
    assert_eq!(h.core.log.count("keyless partners: removal requested"), 1, "要求只執行一次");
    // 名冊讀不懂：旗標亮、原因進 log、按鈕放開
    std::fs::write(&file, "{壞").unwrap();
    assert!(state.act.request_retry());
    h.core.keyless_tick();
    assert!(state.act.failing() && !state.act.retrying());
    assert_eq!(h.core.log.count("keyless partners: removal incomplete"), 1);
    std::fs::write(&file, &rows).unwrap();
    assert!(state.act.request_retry());
    h.core.keyless_tick();
    assert!(!state.act.failing() && state.list.lock().unwrap().removable.is_empty(), "再按就恢復");
    h.set.stop();
    let d = tempfile::tempdir().unwrap();
    let stopped = crate::bridge::Manager::new(None, None, "T".into(), d.path().to_path_buf(), d.path().to_path_buf());
    let e = stopped.remove_keyless().unwrap_err();
    assert!(e.contains("沒有在運作"), "{e}");
}

/// #2479：定時檢查本身就會帶出清單（不用另外呼叫）
#[tokio::test]
async fn _2479_c2_定時檢查帶出舊筆清單() {
    let mut old = worker("舊的", "acp", json!({}));
    old.as_object_mut().unwrap().remove("worker_id");
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({})), old])), &[], "acp", &[]).await;
    let state = h.core.keyless_state();
    assert!(state.list.lock().unwrap().config.is_empty(), "前提：還沒檢查");
    h.core.tick(now()).await;
    assert_eq!(state.list.lock().unwrap().config, vec!["舊的".to_string()]);
    h.set.stop();
}

/// 重讀一次名單，回帶著這個固定編號鍵的視窗的夥伴代號
async fn partner_of_key(h: &mut EH, key: &str) -> Option<crate::partner::id::PartnerId> {
    roster_now(h).await;
    h.core.roster.iter().find(|w| w.worker_id.as_deref() == Some(key)).and_then(|w| w.partner_id.clone())
}

/// #2479：手寫設定的工作者，名單視窗帶設定裡寫的固定編號鍵；換班接手開新對話後鍵與夥伴代號都不變
#[tokio::test]
async fn _2479_c2_手寫工作者換新對話_名單帶同一個固定編號_代號不變() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let session = |h: &EH| ledger_row(h, "wid-Gemini")["session_id"].clone();
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let pid = wait_pid(&admin, "Gemini", |_| true).await;
    let partner = partner_of_key(&mut h, "wid-Gemini").await;
    assert!(partner.is_some(), "名單視窗帶設定寫的那一個，並有夥伴代號");
    let first = session(&h);
    wait_not_busy(&admin, "Gemini").await;
    admin.handover("Gemini", "").unwrap();
    wait_pid(&admin, "Gemini", |p| p != pid).await;
    h.put_pull(to_agent(2, "Gemini", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert_ne!(session(&h), first, "前提：對話編號換了");
    assert_eq!(partner_of_key(&mut h, "wid-Gemini").await, partner);
    h.set.stop();
}

/// #2479：固定編號鍵在接手時產生（不沿用底設定的），改名與重啟沿用，帳本記同一個；移除後再接手是新值
#[tokio::test]
async fn _2479_c2_接手給新的固定編號_改名與重啟沿用_移除後再接手是新值() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut base = grok_base();
    base["worker_id"] = json!("base-key");
    let mut h = eh(Some(json!([base])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let cwd = cwd.display().to_string();
    let name = adopt_blocking(&admin, "sess-grok1", &cwd).await.unwrap()["name"].as_str().unwrap().to_string();
    wait_pid(&admin, &name, |_| true).await;
    let id_of = adopted_key;
    let first = id_of(&h);
    assert!(first.len() == 20 && first.chars().all(|c| c.is_ascii_hexdigit()), "{first}");
    assert_eq!(ledger_row(&h, &first)["session_id"], json!("sess-grok1"), "帳本記在同一把鍵");
    let partner = partner_of_key(&mut h, &first).await;
    assert!(partner.is_some(), "名單視窗帶名冊記的那一個，並有夥伴代號");
    rename_blocking(&admin, &name, "小葛").await.unwrap();
    wait_pid(&admin, "小葛", |_| true).await;
    assert_eq!(id_of(&h), first, "改名沿用");
    assert_eq!(ledger_row(&h, &first)["session_id"], json!("sess-grok1"), "改名後帳本照舊");
    assert_eq!(partner_of_key(&mut h, &first).await, partner, "改名後名單帶同一個固定編號、代號不變");
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "小葛", |_| true).await;
    assert_eq!(id_of(&h), first, "重啟不換");
    assert_eq!(ledger_row(&h, &first)["session_id"], json!("sess-grok1"), "重啟建回來用名冊裡的鍵接同一段");
    assert_ne!(ledger_row(&h, "base-key")["session_id"], json!("sess-grok1"), "接手的對話沒有記到底設定那把鍵上");
    assert_eq!(partner_of_key(&mut h, &first).await, partner, "重啟後代號不變");
    remove_blocking(&admin, "小葛").await.unwrap();
    let again = adopt_blocking(&admin, "sess-grok1", &cwd).await.unwrap();
    assert_eq!(again["already"], json!(false));
    assert_ne!(id_of(&h), first, "移除後再接手是新的一位");
    h.set.stop();
}

/// #2351：升級前就接手的 Grok，帳本沒有開場說明的指紋；重開 ASN 接回同一段對話後，要重送一次開場說明（舊對話裡可能還寫著唯讀）
#[tokio::test]
async fn acp_接手的_grok_舊帳本沒有指紋_重啟後重送開場說明_之後不再送() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap();
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(1, "grok-接手-專案", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let ledger = h.work.path().join(engines::acp_worker::SESSIONS_FILE);
    let read = || serde_json::from_str::<Value>(&std::fs::read_to_string(&ledger).unwrap()).unwrap();
    let key = adopted_key(&h);
    for _ in 0..100 {
        if read()["workers"][&key]["preamble_fp"].as_str().is_some_and(|f| !f.is_empty()) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    let saved: Value = read();
    assert!(saved["workers"][&key]["preamble_fp"].as_str().is_some_and(|f| f.len() == 16), "第一輪送出後記下指紋：{saved}\n{:?}\n{}", h.bodies(), h.log_text());
    // 升級前的帳本：沒有指紋這一欄
    let mut old = saved.clone();
    for (_, w) in old["workers"].as_object_mut().unwrap().iter_mut() {
        w.as_object_mut().unwrap().remove("preamble_fp");
    }
    std::fs::write(&ledger, old.to_string()).unwrap();
    h.restart().await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(2, "grok-接手-專案", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第4輪 含說明]"), "接回同一段對話但指紋缺：重送開場說明：{}", h.bodies()[1]);
    h.put_pull(to_agent(3, "grok-接手-專案", "三")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("[第5輪]") && !h.bodies()[2].contains("含說明"), "重送過就不再送：{}", h.bodies()[2]);
}

#[tokio::test]
async fn acp_接手_載不進來就失敗_不偷偷開新對話_不留工作者_也不留紀錄() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    // 1. 對話不存在（session/load 失敗）
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let e = adopt_blocking(&admin, "sess-none", &cwd.display().to_string()).await.unwrap_err();
    assert!(e.contains("沒能載入那段對話") && e.contains("session not found"), "{e}");
    assert!(!admin.has_worker("grok-接手-專案"));
    h.core.refresh_roster(now()).await;
    assert!(!h.last_roster()["agents"].to_string().contains("grok-接手"));
    let saved = std::fs::read_to_string(h.work.path().join(engines::acp_worker::SESSIONS_FILE)).unwrap_or_default();
    assert!(!saved.contains("sess-none"), "帳本沒留下：{saved}");
    assert!(!h.work.path().join("acp-adopted.json").exists(), "接手名冊沒寫");
    assert!(h.fr.sent().is_empty());
    h.set.stop();
    // 2. agent 沒宣告 loadSession
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st)], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let e = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap_err();
    assert!(e.contains("沒有宣告能載入既有的對話"), "{e}");
    assert!(!admin.has_worker("grok-接手-專案"));
    // 3. 沒有設定 Grok 工作者：不猜指令
    let h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let e = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap_err();
    // 沒有現成的 Grok 工作者：改用開新夥伴的 grok 啟動設定做底（照開新夥伴那條路驗授權與白名單）；這裡的測試環境沒有授權，所以是被擋下，而且說明是哪條路擋的
    // 擋下的原因看這台機器：有啟動設定＝白名單擋（沒有授權）；完全沒裝 CLI（例如 GitHub 的 Linux 建置）＝沒有可用的啟動設定；裝了別的 CLI 但沒裝 grok＝沒有 grok 這個設定（#762）。三種都不能自己猜指令
    assert!(e.contains("改用「開新夥伴」的 grok 設定也開不起來"), "{e}");
    assert!(e.contains("不在允許清單") || e.contains("還沒有可用的啟動設定") || e.contains("沒有這個啟動設定"), "{e}");
    assert!(!admin.has_worker("grok-接手-專案"));
}

#[tokio::test]
async fn acp_接手_寫檔與執行一律放行_工作資料夾白名單換成那段對話的資料夾() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":0}"#).unwrap();
    let st = state.path().display().to_string();
    let h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap();
    let info = admin.info("grok-接手-專案").unwrap();
    assert_eq!(info["permissions"]["write"], "allow", "#2351：接手的專屬工作者寫檔放行");
    assert_eq!(info["permissions"]["execute"], "allow", "底下的 Grok 設定是 execute=deny，接手後也放行");
    assert_eq!(info["cwd"].as_str(), Some(cwd.display().to_string().as_str()));
    assert_eq!(admin.info("Grok").unwrap()["permissions"]["write"], "allow", "既有的 Grok 工作者設定沒被動到");
}

#[tokio::test]
async fn 開新夥伴的請求由核心的定時檢查消化_失敗有中文原因記進引擎_log() {
    let mut h = eh(None, &[], "acp", &[]).await;
    std::fs::write(h.work.path().join("partner-queue.jsonl"), "{\"profile\":\"不存在的模型\",\"name\":\"小格\",\"cwd\":\"C:/\"}\n").unwrap();
    h.core.tick(now()).await;
    let t = h.log_text();
    assert!(t.contains("partner-queue: 沒能開出工作者「小格」") && t.contains("不存在的模型"), "{t}");
    assert!(!h.work.path().join("partner-queue.jsonl").exists(), "請求被認領");
}

#[tokio::test]
async fn acp_名單帶對話編號_後台靠它認得同一位夥伴() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    h.set.refresh_all().await;
    let sid = session_of(&h, "wid-Gemini");
    assert_eq!(h.set.windows()[0].session_id.as_deref(), Some(sid.as_str()), "名單帶的是工作者目前的對話編號");
}

// ================================================================================================
// 改名（B5，#266）：內建通道工作者用新名字重建、帶原本的對話重開（假的 ACP 程式；用接手開出來的專屬工作者，它在名冊裡才能改）
// ================================================================================================

async fn rename_blocking(admin: &ByShown, name: &str, new_name: &str) -> Result<Value, String> {
    let (a, n, m) = (admin.clone(), name.to_string(), new_name.to_string());
    tokio::task::spawn_blocking(move || a.rename(&n, &m)).await.unwrap()
}

fn read_json(h: &EH, file: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(h.work.path().join(file)).unwrap_or_default()).unwrap_or(Value::Null)
}

/// 對話帳本裡固定編號鍵是 `key` 的那一筆（沒有就是 Null）
fn ledger_row(h: &EH, key: &str) -> Value {
    read_json(h, engines::acp_worker::SESSIONS_FILE)["workers"][key].clone()
}

/// 帳本裡那一位目前的對話編號（一定要有）
fn session_of(h: &EH, key: &str) -> String {
    ledger_row(h, key)["session_id"].as_str().unwrap().to_string()
}

/// 接手名冊第一位的固定編號鍵（沒有就是空字串）
fn adopted_key(h: &EH) -> String {
    read_json(h, "acp-adopted.json")["adopted"][0]["worker_id"].as_str().unwrap_or_default().to_string()
}

/// 接手一段已有 2 輪的對話（sess-grok1），開出專屬工作者「grok-接手-專案」；extra 是額外的工作者設定
async fn rename_rig(state: &tempfile::TempDir, extra: Vec<Value>) -> (EH, ByShown, String) {
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut workers = vec![grok_base()];
    workers.extend(extra);
    let h = eh(Some(json!(workers)), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1"), ("FAKE_ACP_MODELS", "grok-4.7,grok-4.6")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let name = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap()["name"].as_str().unwrap().to_string();
    wait_pid(&admin, &name, |_| true).await;
    (h, admin, name)
}

async fn roster_now(h: &mut EH) {
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
}

async fn wait_not_busy(admin: &ByShown, name: &str) {
    for _ in 0..600 {
        if admin.info(name).unwrap()["status"] != json!("busy") {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    panic!("一直在忙");
}

#[tokio::test]
async fn acp_改名_名單換新名字對話編號不變_下一輪接著原本的對話且說明是新名字_檔案換新key_重啟還在_寄給舊名的信收得到() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, old) = rename_rig(&state, vec![]).await;
    set_model_blocking(&admin, &old, "grok-4.6").await.unwrap();
    roster_now(&mut h).await;
    h.put_pull(to_agent(1, &old, "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("[第3輪 含說明"), "{}", h.bodies()[0]);
    wait_not_busy(&admin, &old).await;
    let pid = wait_pid(&admin, &old, |_| true).await;
    let models_before = models_text(&h);
    let r = rename_blocking(&admin, &old, "小葛").await.unwrap();
    assert_eq!((r["pid"].as_u64(), r["old_name"].as_str(), r["new_name"].as_str()), (Some(pid), Some(old.as_str()), Some("小葛")));
    assert!(admin.has_worker("小葛") && !admin.has_worker(&old), "工作者清單換成新名字");
    let new_pid = wait_pid(&admin, "小葛", |p| p != pid).await;
    wait_dead(pid, "舊驅動結束了").await;
    assert_eq!(admin.info("小葛").unwrap()["cwd"].as_str(), Some(h.work.path().join("專案").display().to_string().as_str()), "工作資料夾不變");
    assert_eq!(admin.info("小葛").unwrap()["model"], json!("grok-4.6"), "選過的模型跟著走");
    // 名單：新名字、同一個對話編號（後台靠它認得是同一位改名）
    roster_now(&mut h).await;
    let ws = h.set.windows();
    assert!(ws.iter().all(|w| w.name != old), "名單上沒有舊名字");
    assert_eq!(ws.iter().find(|w| w.name == "小葛").and_then(|w| w.session_id.clone()).as_deref(), Some("sess-grok1"));
    // 帳本與記下的模型照固定編號鍵記、不用搬；接手名冊換成新名字，另記一筆舊名對照
    assert_eq!(ledger_row(&h, &adopted_key(&h))["session_id"], json!("sess-grok1"));
    assert_eq!(engines::acp_admin::read_adopted(&h.work.path().join("acp-adopted.json")).iter().map(|e| e.0.clone()).collect::<Vec<_>>(), vec!["小葛".to_string()]);
    assert_eq!(models_text(&h), models_before, "改名不碰記下的模型");
    assert_eq!(recorded_models(&h)["models"][adopted_key(&h)], json!("grok-4.6"));
    let renamed = read_json(&h, engines::acp_renames::RENAMES_FILE);
    assert_eq!((renamed["renamed"][0]["from"].as_str(), renamed["renamed"][0]["worker_id"].as_str()), (Some(old.as_str()), Some(adopted_key(&h).as_str())), "{renamed}");
    // 下一輪：接著原本的對話（第 4 輪），重送開頭說明，裡面是新名字並告知改名
    h.put_pull(to_agent(2, "小葛", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    let b = h.bodies()[1].clone();
    assert!(b.contains("[第4輪 含說明") && b.contains("〈名=小葛〉〈改名〉"), "{b}");
    assert_eq!(h.fr.sent()[1]["from_agent"].as_str(), Some("小葛"));
    assert_eq!(wait_pid(&admin, "小葛", |_| true).await, new_pid);
    // 寄給舊名的信交給新名字；說明只在改名後第一輪
    h.put_pull(to_agent(3, &old, "三")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert!(h.bodies()[2].contains("[第5輪") && !h.bodies()[2].contains("含說明"), "{}", h.bodies()[2]);
    assert_eq!(h.fr.sent()[2]["from_agent"].as_str(), Some("小葛"));
    // 重啟 ASN：還是新名字，接著同一段對話；舊名對照還在
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert!(admin.has_worker("小葛") && !admin.has_worker(&old), "重啟後還是新名字");
    assert_eq!(h.set.canonical_name(&old), "小葛", "重啟後舊名對照還在");
    h.put_pull(to_agent(4, &old, "四")).await;
    h.wait("回覆4", |h| h.fr.sent().len() == 4).await;
    assert!(h.bodies()[3].contains("[第6輪"), "{}", h.bodies()[3]);
    // 7 天後忘掉：舊名不再換成新名字
    let mut v = read_json(&h, engines::acp_renames::RENAMES_FILE);
    v["renamed"][0]["at"] = json!(now() - engines::acp_renames::KEEP_MS - 1);
    std::fs::write(h.work.path().join(engines::acp_renames::RENAMES_FILE), v.to_string()).unwrap();
    assert_eq!(h.set.canonical_name(&old), old, "滿 7 天就忘");
}

#[tokio::test]
async fn acp_改名_連續改名串起來_改回原名照常() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, old) = rename_rig(&state, vec![]).await;
    rename_blocking(&admin, &old, "小乙").await.unwrap();
    wait_pid(&admin, "小乙", |_| true).await;
    rename_blocking(&admin, "小乙", "小丙").await.unwrap();
    wait_pid(&admin, "小丙", |_| true).await;
    assert_eq!((h.set.canonical_name(&old), h.set.canonical_name("小乙")), ("小丙".to_string(), "小丙".to_string()), "A→B→C 串起來");
    roster_now(&mut h).await;
    h.put_pull(to_agent(1, &old, "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert_eq!(h.fr.sent()[0]["from_agent"].as_str(), Some("小丙"));
    assert!(h.bodies()[0].contains("[第3輪 含說明") && h.bodies()[0].contains("〈名=小丙〉〈改名〉"), "{}", h.bodies()[0]);
    // 改回原名：原名是活的名字了，不再被轉走
    wait_not_busy(&admin, "小丙").await;
    rename_blocking(&admin, "小丙", &old).await.unwrap();
    assert_eq!(h.set.canonical_name(&old), old);
    assert_eq!(h.set.canonical_name("小乙"), old);
}

#[tokio::test]
async fn acp_改名_處理信件中拒絕且什麼都不動_做完再改就行() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, old) = rename_rig(&state, vec![]).await;
    roster_now(&mut h).await;
    let gate = h.work.path().join("gate-rename");
    h.put_pull(to_agent(1, &old, &format!("一\n@@GATE {}", gate.display()))).await;
    // 第一封卡在閘門（#498：不靠時間）；信一排進去名單就是忙碌，放行前一直是
    assert_eq!(admin.info(&old).unwrap()["status"], json!("busy"), "閘門沒放行前一定是忙碌");
    let pid = wait_pid(&admin, &old, |_| true).await;
    let before = (std::fs::read_to_string(h.work.path().join(engines::acp_worker::SESSIONS_FILE)).unwrap(), std::fs::read_to_string(h.work.path().join("acp-adopted.json")).unwrap());
    let e = rename_blocking(&admin, &old, "小葛").await.unwrap_err();
    assert!(e.contains("正在處理信件"), "{e}");
    assert!(admin.has_worker(&old) && !admin.has_worker("小葛"));
    assert_eq!(wait_pid(&admin, &old, |_| true).await, pid, "程序沒被碰");
    let after = (std::fs::read_to_string(h.work.path().join(engines::acp_worker::SESSIONS_FILE)).unwrap(), std::fs::read_to_string(h.work.path().join("acp-adopted.json")).unwrap());
    assert_eq!(before, after, "帳本與名冊沒動");
    assert!(!h.work.path().join(engines::acp_renames::RENAMES_FILE).exists(), "沒記舊名對照");
    std::fs::write(&gate, "go").unwrap();
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert_eq!(h.fr.sent()[0]["from_agent"].as_str(), Some(old.as_str()), "那封信照原名做完");
    wait_not_busy(&admin, &old).await;
    rename_blocking(&admin, &old, "小葛").await.unwrap();
    assert!(admin.has_worker("小葛"));
}

#[tokio::test]
async fn acp_改名_設定檔裡的_沒對話的_已停止的_同名的_都擋下且說明簡短() {
    let state = tempfile::tempdir().unwrap();
    let (h, admin, old) = rename_rig(&state, vec![worker("Gemini", "acp", json!({}))]).await;
    // 名冊裡有、這次沒開起來的也算同名
    std::fs::write(h.work.path().join("acp-partners.json"), json!({ "version": 1, "partners": [{ "name": "幽靈", "profile": "grok", "cwd": "C:/x", "at": 1 }] }).to_string()).unwrap();
    let upper = old.to_uppercase();
    for (new, want) in [("grok", "已有同名的夥伴，換個名字"), ("GEMINI", "已有同名的夥伴，換個名字"), ("幽靈", "已有同名的夥伴，換個名字"), (upper.as_str(), "新名字和現在的一樣")] {
        assert_eq!(rename_blocking(&admin, &old, new).await.unwrap_err(), want, "{new}");
    }
    let e = rename_blocking(&admin, "Gemini", "小新").await.unwrap_err();
    assert_eq!(e, "這位是另外設定的，請告訴管理者改名");
    let bad = rename_blocking(&admin, &old, "-壞").await.unwrap_err();
    assert_eq!(bad, engines::acp_admin::BAD_NAME);
    assert!(h.log_text().contains("擋下：這位是另外設定的"), "擋下的原因也記 log");
    // 改名的每一句說明（含失敗、處理中）都在 20 字內（擁有者 #1227），細節記 log
    let all = [e.as_str(), bad.as_str(), "還沒有對話，請先寄一封信給它", "已停止，請先重開", "已有同名的夥伴，換個名字", "新名字和現在的一樣", "找不到這個工作者", "工作者正在處理信件，等它做完再試", "工作者正在啟動，稍後再試", "這個工作者正在關閉", "工作者管理還沒啟動", engines::acp_admin::RENAME_FAILED, engines::acp_admin::RENAME_HALF];
    for msg in all {
        assert!(msg.chars().count() <= 20, "給人看的說明 20 字內：{msg}");
    }
    // 已停止：先重開
    let (a2, o2) = (admin.clone(), old.clone());
    tokio::task::spawn_blocking(move || a2.stop(&o2)).await.unwrap().unwrap();
    assert_eq!(rename_blocking(&admin, &old, "小新").await.unwrap_err(), "已停止，請先重開");
    let (a2, o2) = (admin.clone(), old.clone());
    tokio::task::spawn_blocking(move || a2.restart(&o2)).await.unwrap().unwrap();
    wait_pid(&admin, &old, |_| true).await;
    // 換班接手後還沒有對話：後台會當成新夥伴，所以擋
    let (a2, o2) = (admin.clone(), old.clone());
    tokio::task::spawn_blocking(move || a2.handover(&o2, "")).await.unwrap().unwrap();
    assert_eq!(rename_blocking(&admin, &old, "小新").await.unwrap_err(), "還沒有對話，請先寄一封信給它");
    assert!(admin.has_worker(&old) && admin.has_worker("Gemini") && !admin.has_worker("小新"), "都沒動");
    assert!(!h.work.path().join(engines::acp_renames::RENAMES_FILE).exists());
}

#[tokio::test]
async fn acp_改名_寫檔失敗就把改過的都改回去_用原名重開() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, old) = rename_rig(&state, vec![]).await;
    set_model_blocking(&admin, &old, "grok-4.6").await.unwrap();
    roster_now(&mut h).await;
    h.put_pull(to_agent(1, &old, "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    wait_not_busy(&admin, &old).await;
    // 最後一步（舊名對照）寫不進去：那個位置是一個資料夾
    let blocker = h.work.path().join(engines::acp_renames::RENAMES_FILE);
    std::fs::create_dir_all(blocker.join("擋住")).unwrap();
    let models_before = models_text(&h);
    let e = rename_blocking(&admin, &old, "小葛").await.unwrap_err();
    assert_eq!(e, engines::acp_admin::RENAME_FAILED, "說明簡短，原因不放進說明");
    assert!(admin.has_worker(&old) && !admin.has_worker("小葛"), "工作者清單還是原名");
    assert_eq!(ledger_row(&h, &adopted_key(&h))["session_id"], json!("sess-grok1"), "帳本沒動");
    assert_eq!(engines::acp_admin::read_adopted(&h.work.path().join("acp-adopted.json"))[0].0, old, "接手名冊改回原名");
    assert_eq!(models_text(&h), models_before, "改名不碰記下的模型");
    assert_eq!(recorded_models(&h)["models"][adopted_key(&h)], json!("grok-4.6"));
    assert!(h.log_text().contains("舊名對照寫不進去"), "細節記在 log");
    assert!(!h.log_text().contains("還原失敗"), "全部改回去了，不記還原失敗");
    // 用原名重開，接著原本的對話，不重送說明
    wait_pid(&admin, &old, |_| true).await;
    h.put_pull(to_agent(2, &old, "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第4輪") && !h.bodies()[1].contains("含說明"), "{}", h.bodies()[1]);
    assert_eq!(h.fr.sent()[1]["from_agent"].as_str(), Some(old.as_str()));
}

#[tokio::test]
async fn acp_改名後_有活的同名視窗就照原名送給它_舊名對照不能蓋過_沒有活的才送新名字() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, old) = rename_rig(&state, vec![]).await;
    rename_blocking(&admin, &old, "小葛").await.unwrap();
    wait_pid(&admin, "小葛", |_| true).await;
    // 新開一個叫舊名的 Claude 視窗：寄給舊名的信送到它，不是改名後的工作者
    put_session(h.sessions.path(), 5100, &old, "idle", now());
    roster_now(&mut h).await;
    assert_eq!(h.set.canonical_name(&old), "小葛", "引擎那一層還記得對照");
    h.put_pull(to_agent(1, &old, "給新開的同名視窗")).await;
    let said = h.sink.said.lock().unwrap().join("\n");
    assert!(said.contains("給新開的同名視窗"), "交給同名的 Claude 視窗：{said}");
    assert!(h.fr.sent().is_empty(), "改名後的工作者沒有收到：{:?}", h.fr.sent());
    assert!(h.core.log.recent().join("\n").contains("skipped"), "舊名對照被略過要記 log");
    // 那個視窗關掉了（名單上沒有活的舊名）：才交給新名字
    std::fs::remove_file(h.sessions.path().join("5100.json")).unwrap();
    roster_now(&mut h).await;
    h.put_pull(to_agent(2, &old, "沒有同名視窗了")).await;
    h.wait("回覆", |h| h.fr.sent().len() == 1).await;
    assert_eq!(h.fr.sent()[0]["from_agent"].as_str(), Some("小葛"));
    assert!(!h.sink.said.lock().unwrap().join("\n").contains("沒有同名視窗了"), "沒有交給已關的視窗");
}

#[tokio::test]
async fn acp_改名後再接手同一段對話_回已經接過了_不重複開() {
    let state = tempfile::tempdir().unwrap();
    let (h, admin, old) = rename_rig(&state, vec![]).await;
    rename_blocking(&admin, &old, "小葛").await.unwrap();
    let cwd = h.work.path().join("專案").display().to_string();
    let again = adopt_blocking(&admin, "sess-grok1", &cwd).await.unwrap();
    assert_eq!((again["already"].clone(), again["name"].as_str()), (json!(true), Some("小葛")));
    assert!(!admin.has_worker(&old), "沒有用原本的名字再開一個");
    assert_eq!(engines::acp_admin::read_adopted(&h.work.path().join("acp-adopted.json")).len(), 1);
}

// =============================================================================================
// 內建通道：重開 ASN 時沒做完的信（#828）
// =============================================================================================

const RESEND_WORDS: &str = "上一輪可能做到一半";

fn bridge_log(h: &EH) -> String {
    h.core.log.recent().join("\n")
}

fn gate_of(h: &EH) -> std::path::PathBuf {
    h.work.path().join("gate-828")
}

async fn wait_started(h: &mut EH, n: u32) {
    let (work, id) = (h.work.path().to_path_buf(), uid(n));
    h.wait("這封開始了", move |_| crate::bridge::channel_turns::started(&work, &id)).await;
}

async fn channel_h() -> EH {
    eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await
}

#[tokio::test]
async fn 通道信_這一輪結束才_ack_寄回後記號清掉() {
    let mut h = channel_h().await;
    let gate = gate_of(&h);
    h.put_pull(to_agent(1, "Gemini", &format!("一\n@@GATE {}", gate.display()))).await;
    wait_started(&mut h, 1).await;
    h.wait("轉交完", |h| bridge_log(h).contains("ack when the turn ends")).await;
    assert!(h.fr.acked().is_empty(), "還在處理不能 ack");
    std::fs::write(&gate, "go").unwrap();
    h.wait("回覆", |h| h.fr.sent().len() == 1).await;
    h.wait("ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert!(!crate::bridge::channel_turns::started(h.work.path(), &uid(1)), "結束就清掉記號");
}

#[tokio::test]
async fn 通道信_回信暫時寄不出去_進寄件匣_照常_ack() {
    let mut h = channel_h().await;
    {
        let mut s = h.fr.st.lock().unwrap();
        s.send_fail_n = 50;
        s.send_fail_code = 503;
    }
    h.put_pull(to_agent(1, "Gemini", "@@ECHO_ALL 一")).await;
    h.wait("ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert!(h.fr.sent().is_empty());
    assert_eq!(h.core.outbox_ids().len(), 1, "回信已保管在寄件匣");
}

#[tokio::test]
async fn 通道信_不用回的_也是做完才_ack_不寄回() {
    let mut h = channel_h().await;
    let gate = gate_of(&h);
    h.put_pull(mail(1, json!({"to_agent": "Gemini", "body": format!("一\n@@GATE {}", gate.display()), "expects_reply": false}))).await;
    wait_started(&mut h, 1).await;
    h.wait("轉交完", |h| bridge_log(h).contains("ack when the turn ends")).await;
    assert!(h.fr.acked().is_empty(), "還在處理不能 ack");
    std::fs::write(&gate, "go").unwrap();
    h.wait("ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert!(h.fr.sent().is_empty(), "不用回的不寄回");
    h.restart().await;
    h.core.pull("test", now()).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(bridge_log(&h).matches("resent after restart").count(), 0, "做完的不重送");
}

#[tokio::test]
async fn 通道信_處理中重開_重送一次_內文提示可能做到一半() {
    let mut h = channel_h().await;
    let gate = gate_of(&h);
    h.put_pull(to_agent(1, "Gemini", &format!("@@ECHO_ALL 一\n@@GATE {}", gate.display()))).await;
    wait_started(&mut h, 1).await;
    h.wait("轉交完", |h| bridge_log(h).contains("ack when the turn ends")).await;
    h.restart().await;
    assert!(h.fr.acked().is_empty(), "重開前沒做完，信還在信箱");
    std::fs::write(&gate, "go").unwrap();
    h.core.pull("test", now()).await;
    h.wait("回覆", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains(RESEND_WORDS), "{}", h.bodies()[0]);
    h.wait("ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert!(!crate::bridge::channel_turns::started(h.work.path(), &uid(1)));
    assert!(!crate::bridge::channel_turns::resent(h.work.path(), &uid(1)), "結束就清掉重送記號");
}

#[tokio::test]
async fn 通道信_排隊還沒開始的_重開後重送_不加提示() {
    let mut h = channel_h().await;
    let gate = gate_of(&h);
    h.put_pull(to_agent(1, "Gemini", &format!("@@ECHO_ALL 第一封\n@@GATE {}", gate.display()))).await;
    wait_started(&mut h, 1).await;
    h.put_pull(to_agent(2, "Gemini", "@@ECHO_ALL 第二封")).await;
    let second = uid(2);
    h.wait("第二封排進去", move |h| bridge_log(h).contains(&format!("forwarded id={second}"))).await;
    h.restart().await;
    std::fs::write(&gate, "go").unwrap();
    h.core.pull("test", now()).await;
    h.wait("兩封都回", |h| h.fr.sent().len() == 2).await;
    let bodies = h.bodies();
    let first = bodies.iter().find(|b| b.contains("第一封")).unwrap();
    let queued = bodies.iter().find(|b| b.contains("第二封")).unwrap();
    assert!(first.contains(RESEND_WORDS), "{first}");
    assert!(!queued.contains(RESEND_WORDS), "{queued}");
}

#[tokio::test]
async fn 通道信_重送一次還沒做完_通知寄件人_不再重送() {
    let mut h = channel_h().await;
    h.put_pull(to_agent(1, "Gemini", "@@SLEEP")).await;
    wait_started(&mut h, 1).await;
    h.wait("轉交完", |h| bridge_log(h).contains("ack when the turn ends")).await;
    h.restart().await;
    h.core.pull("test", now()).await;
    h.wait("重送", |h| bridge_log(h).contains("resent after restart")).await;
    wait_started(&mut h, 1).await;
    h.wait("再轉交完", |h| bridge_log(h).contains("ack when the turn ends")).await;
    h.restart().await;
    h.core.pull("test", now()).await;
    h.wait("通知寄件人", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("沒有處理完"), "{}", h.bodies()[0]);
    h.wait("ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert!(!crate::bridge::channel_turns::resent(h.work.path(), &uid(1)));
    let log = bridge_log(&h);
    assert!(!log.contains("resent after restart"), "第二次重開不再重送：{log}");
}

// ---- #1366：群組點名交給內建通道，這一輪沒有文字（想做的事被政策擋下、或判斷跟它無關）：當成「看過、不回」，不算轉交失敗、不貼通知

#[tokio::test]
async fn guard_1486_群組點名交給通道_這一輪沒有回覆文字_當成看過不回_不貼沒轉交的通知() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"permissions": {"execute": "deny"}}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, "@@RUN dir")]);
    h.core.pull_rooms(now()).await;
    h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    h.wait("這一輪結束", |h| h.log_text().contains("看過、不回") || h.core.log.recent().iter().any(|l| l.contains("forward failed"))).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let log = h.core.log.recent();
    assert!(!log.iter().any(|l| l.contains("forward failed")), "不算轉交失敗：{log:?}");
    assert!(h.fr.st.lock().unwrap().room_posts.is_empty(), "群組不該收到「沒有轉交給…」的通知");
}

#[tokio::test]
async fn 群組點名交給通道_有回覆文字照舊貼回群組() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, "請回一行")]);
    h.core.pull_rooms(now()).await;
    h.wait("回覆貼進群組", |h| !h.fr.st.lock().unwrap().room_posts.is_empty()).await;
    let p = h.fr.st.lock().unwrap().room_posts[0].clone();
    assert!(!p.to_string().contains("（收發室）"), "是它的回覆，不是通知：{p}");
}

#[tokio::test]
async fn guard_1486_群組訊息交給通道時_提示它不一定要回_不要寫檔或執行指令() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, "@@ECHO_PROMPT")]);
    h.core.pull_rooms(now()).await;
    h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
    let text = crate::bridge::rooms::room_text_waited("專案群", &json!({"seq": 2, "from": "W~W-政策", "trust": "member", "body": "x"}), None, 0, "acp");
    assert!(text.contains(crate::bridge::rooms::ACP_ROOM_NOTE), "{text}");
    let claude = crate::bridge::rooms::room_text_waited("專案群", &json!({"seq": 2, "from": "W~W-政策", "trust": "member", "body": "x"}), None, 0, "claude");
    assert!(!claude.contains(crate::bridge::rooms::ACP_ROOM_NOTE), "Claude 視窗不加這行");
}

// ---- #1670：上游 5xx 延遲補送（2 分鐘、10 分鐘各一次）與恢復通知。延遲縮成毫秒，不真的等 2 分鐘

/// 群組裡貼出來的內文
fn room_bodies(h: &EH) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|v| v["body"].as_str().unwrap_or("").to_string()).collect()
}

fn mark_lines(p: &Path) -> usize {
    std::fs::read_to_string(p).map(|t| t.lines().filter(|l| !l.is_empty()).count()).unwrap_or(0)
}

/// 補送靠核心的定時檢查：一邊處理引擎事件、一邊 tick，直到條件成立（最多 40 秒）
async fn tick_wait(h: &mut EH, what: &str, f: impl Fn(&EH) -> bool) {
    let t0 = std::time::Instant::now();
    loop {
        while let Ok(ev) = h.rx.try_recv() {
            h.core.on_engine_event(ev, now()).await;
        }
        h.core.tick(now()).await;
        if f(h) {
            return;
        }
        if t0.elapsed() > std::time::Duration::from_secs(40) {
            panic!("等不到：{what}\n--- 引擎 log ---\n{}\n--- 橋 log ---\n{}\n--- 群組 ---\n{:?}", h.log_text(), h.core.log.recent().join("\n"), room_bodies(h));
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
}

/// 再多等這麼久（期間照常處理事件與 tick），用來確認「之後不會再有動作」
async fn tick_for(h: &mut EH, ms: u64) {
    let t0 = std::time::Instant::now();
    while t0.elapsed() < std::time::Duration::from_millis(ms) {
        while let Ok(ev) = h.rx.try_recv() {
            h.core.on_engine_event(ev, now()).await;
        }
        h.core.tick(now()).await;
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
}

#[tokio::test]
async fn 單號1670_上游502_502_200_延遲補送那次成功_群組不貼失敗說明() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600]; // 正式值是 2 分鐘、10 分鐘
    let mark = h.work.path().join("up1670a.txt");
    room_for(&h, vec![(2, &format!("請處理這件事\n@@UP502_FIRST 2 {}", mark.display()))]);
    h.core.pull_rooms(now()).await;
    // 第 1 次（原本）502、第 2 次（工作者自己 10 秒重試）502、第 3 次（延遲補送）200
    tick_wait(&mut h, "補送成功、回覆貼進群組", |h| room_bodies(h).iter().any(|b| b.contains("收到："))).await;
    assert_eq!(mark_lines(&mark), 3, "共送了三次");
    let log = h.core.log.recent().join("\n");
    assert!(log.contains("upstream-retry scheduled") && log.contains("upstream-retry resent"), "{log}");
    // 第一次失敗後群組立刻看得到過渡說明（不用重新點名）；補送成功後沒有最終失敗說明，群組最後多出的是它的回覆
    let bodies = room_bodies(&h);
    assert_eq!(bodies.len(), 2, "{bodies:?}");
    assert!(bodies[0].contains("收發室會自動再試") && bodies[0].contains("不用重新點名") && bodies[0].contains("暫時出錯（502）"), "{bodies:?}");
    assert!(bodies[1].contains("收到："), "{bodies:?}");
    assert!(!bodies.iter().any(|b| b.contains("這一輪沒有處理")), "補送成功就不貼最終失敗說明：{bodies:?}");
}

#[tokio::test]
async fn 單號1670_連續502_補送有上限_總共四次就停_之後才貼失敗說明() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    let mark = h.work.path().join("up1670b.txt");
    room_for(&h, vec![(2, &format!("請處理這件事\n@@UP502_FIRST 99 {}", mark.display()))]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "補送用完、貼出失敗說明", |h| room_bodies(h).iter().any(|b| b.contains("這一輪沒有處理"))).await;
    tick_for(&mut h, 2500).await; // 再等一陣子，確認不會繼續重送
    // 原本 1 ＋ 工作者 10 秒重試 1 ＋ 延遲補送 2 ＝ 4
    assert_eq!(mark_lines(&mark), 4, "{}\n{}", h.log_text(), h.core.log.recent().join("\n"));
    let bodies = room_bodies(&h);
    assert_eq!(bodies.len(), 2, "過渡說明一則、最後的失敗說明一則：{bodies:?}");
    assert_eq!(bodies.iter().filter(|b| b.contains("收發室會自動再試")).count(), 1, "過渡說明只貼一次（補送中再失敗不重複）：{bodies:?}");
    assert!(bodies[0].contains("收發室會自動再試") && bodies[1].contains("這一輪沒有處理，請稍後再點名"), "先過渡、補送用完才貼最終說明：{bodies:?}");
    assert!(h.core.log.recent().iter().filter(|l| l.contains("upstream-retry scheduled")).count() == 2);
    assert!(!h.work.path().join("retry-pending.json").exists(), "補送用完後待補送的存檔已清掉");
}

#[tokio::test]
async fn 單號1670_這一輪已經有工具步驟_不排延遲補送() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    let mark = h.work.path().join("workers").join("Gemini").join("steps1670.txt");
    room_for(&h, vec![(2, &format!("請處理這件事\n@@WRITE_UP502 {}", mark.display()))]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "直接貼失敗說明", |h| room_bodies(h).iter().any(|b| b.contains("那邊暫時出錯（502）"))).await;
    tick_for(&mut h, 1500).await;
    assert_eq!(mark_lines(&mark), 1, "只動手一次");
    let log = h.core.log.recent().join("\n");
    assert!(!log.contains("upstream-retry scheduled") && log.contains("upstream-retry skipped"), "{log}");
    assert_eq!(room_bodies(&h).len(), 1);
}

#[tokio::test]
async fn 單號1670_事故後連續三次成功_補一句又能處理了_並重送最近沒處理的那則_只通知一次() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    let mark = h.work.path().join("up1670c.txt");
    let first = format!("第一則\n@@UP502_FIRST 4 {}", mark.display()); // 前四次送出都 502，第五次（恢復時重送）才成功
    room_for(&h, vec![(2, &first)]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "補送用完、貼出失敗說明", |h| room_bodies(h).iter().any(|b| b.contains("這一輪沒有處理"))).await;
    assert_eq!(mark_lines(&mark), 4);
    tick_for(&mut h, 600).await; // 讓失敗那一輪的假 agy 行程先收尾，免得下一則撞上快結束的舊行程（與本單無關的既有時間差）
    // 上游好了：後面三則正常處理。前兩次成功還不算恢復
    room_for(&h, vec![(2, &first), (3, "第二則"), (4, "第三則")]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "兩則正常回覆", |h| room_bodies(h).iter().filter(|b| b.contains("收到：")).count() == 2).await;
    assert!(!room_bodies(&h).iter().any(|b| b.contains("又能處理了")), "連續兩次不算：{:?}", room_bodies(&h));
    room_for(&h, vec![(2, &first), (3, "第二則"), (4, "第三則"), (5, "第四則")]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "恢復通知與重送", |h| room_bodies(h).iter().any(|b| b.contains("又能處理了")) && room_bodies(h).iter().filter(|b| b.contains("收到：")).count() == 4).await;
    tick_for(&mut h, 800).await;
    let bodies = room_bodies(&h);
    assert_eq!(bodies.iter().filter(|b| b.contains("又能處理了")).count(), 1, "同一次事故只通知一次：{bodies:?}");
    assert!(bodies.iter().any(|b| b.contains("又能處理了") && b.contains("重新送給它")), "{bodies:?}");
    // 後面幾則的上文會帶到第一則的內容，假 agy 的記號檔不能拿來數，改看核心的 log：延遲補送 2 次 ＋ 恢復時重送 1 次，恢復只發生一次
    let log = h.core.log.recent();
    assert_eq!(log.iter().filter(|l| l.contains("upstream-retry resent")).count(), 3, "恢復時只重送那一則一次：{log:?}");
    assert_eq!(log.iter().filter(|l| l.contains("upstream-retry recovered")).count(), 1);
}

fn ui_log_text(h: &EH) -> String {
    std::fs::read_to_string(h.work.path().join("ui.log")).unwrap_or_default()
}

#[tokio::test]
async fn 單號1670_排了補送就重啟_ui_log記一行已放棄_存檔清掉_再重啟不重複寫() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [600_000, 600_000]; // 補送排得很遠：重啟時一定還在等
    let file = h.work.path().join("retry-pending.json");
    assert!(!file.exists() && !ui_log_text(&h).contains("在等補送"), "前提：沒有待補送");
    room_for(&h, vec![(2, "請處理這件事
@@UP502")]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "排了補送、貼出過渡說明", |h| room_bodies(h).iter().any(|b| b.contains("收發室會自動再試"))).await;
    let saved = std::fs::read_to_string(&file).expect("排補送時就把等待中的點名存檔");
    assert!(saved.contains("R1") && saved.contains("Gemini") && saved.contains("\"seq\":2"), "{saved}");
    assert!(!saved.contains("UP502") && !saved.contains("請處理"), "存檔不記內文：{saved}");
    h.restart().await;
    let ui = ui_log_text(&h);
    assert!(ui.contains("上次關閉時有 1 則群組點名在等補送（#2 Gemini），已放棄"), "{ui}");
    assert!(!ui.contains("UP502") && !ui.contains("請處理"), "log 不寫內文：{ui}");
    assert!(h.core.log.recent().iter().any(|l| l.contains("上次關閉時有 1 則群組點名在等補送")), "bridge.log 也記一行");
    assert!(!file.exists(), "寫完就清掉存檔");
    h.restart().await;
    assert_eq!(ui_log_text(&h).matches("在等補送").count(), 1, "沒有待補送時重啟不再寫");
}

#[tokio::test]
async fn 單號1670_補送成功後存檔清掉_重啟不寫任何東西() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    let mark = h.work.path().join("up1670d.txt");
    let file = h.work.path().join("retry-pending.json");
    room_for(&h, vec![(2, &format!("請處理這件事
@@UP502_FIRST 2 {}", mark.display()))]);
    h.core.pull_rooms(now()).await;
    // 「排了補送」看曾經發生過的紀錄，不看存檔此刻在不在：補送間隔很短時，存檔寫了又在兩次檢查之間被清掉，
    // 只看檔案會錯過（#2573：CI 偶發「等不到：排了補送」）
    tick_wait(&mut h, "排了補送", |h| file.exists() || h.core.log.recent().iter().any(|l| l.contains("upstream-retry scheduled"))).await;
    tick_wait(&mut h, "補送成功", |h| room_bodies(h).iter().any(|b| b.contains("收到："))).await;
    tick_wait(&mut h, "存檔清掉", |_| !file.exists()).await;
    assert!(h.core.log.recent().iter().any(|l| l.contains("upstream-retry resent")), "要真的走過補送：{}", h.core.log.recent().join("\n"));
    h.restart().await;
    assert!(!ui_log_text(&h).contains("在等補送"), "{}", ui_log_text(&h));
    assert!(!h.core.log.recent().iter().any(|l| l.contains("在等補送")));
}

#[tokio::test]
async fn 單號1670_非agy協定的工作者碰到上游5xx_不排延遲補送_直接貼最終失敗說明() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    room_for(&h, vec![(2, "請處理這件事
@@UP502")]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "直接貼最終失敗說明", |h| room_bodies(h).iter().any(|b| b.contains("這一輪沒有處理，請稍後再點名"))).await;
    tick_for(&mut h, 1200).await;
    let bodies = room_bodies(&h);
    assert_eq!(bodies.len(), 1, "{bodies:?}");
    assert!(!bodies[0].contains("收發室會自動再試"), "{bodies:?}");
    let log = h.core.log.recent().join("
");
    assert!(!log.contains("upstream-retry scheduled") && !log.contains("upstream-retry resent"), "{log}");
    assert!(!h.work.path().join("retry-pending.json").exists());
}

#[tokio::test]
async fn 單號1670_收發室通知類的群組訊息遇上游502_不排補送_不寫存檔_不貼過渡說明也不貼失敗說明() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    // 開頭是收發室通知的字頭：被退時不再通知（連環通知的防護），補送也不能繞過它
    room_for(&h, vec![(2, "（收發室）群組訊息 #1 甲 沒有轉交給 Gemini，對方還沒看到。
@@UP502")]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "這一輪失敗、通知類不再通知", |h| h.core.log.recent().iter().any(|l| l.contains("room failure notice not posted"))).await;
    tick_for(&mut h, 1500).await;
    let log = h.core.log.recent().join("
");
    assert!(!log.contains("upstream-retry scheduled") && !log.contains("upstream-retry resent"), "{log}");
    assert!(!h.work.path().join("retry-pending.json").exists());
    assert!(room_bodies(&h).is_empty(), "不貼過渡說明、也不貼失敗說明：{:?}", room_bodies(&h));
}

// ---- #1828：補送前先讀群組後台，已經有人回了就不補送

/// 群組 R1：第 2 則是點名 Gemini 的那則，後面接上 extra（seq、from、body、reply_to）
fn room_with_followups(h: &EH, first: &str, extra: Vec<(u64, &str, &str, Value)>) {
    let mut messages = vec![json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": first, "mentions": [], "at": "t", "forMe": {"Gemini": true}})];
    for (seq, from, body, reply_to) in &extra {
        let mut m = json!({"seq": seq, "from": from, "from_name": "某人", "trust": "member", "body": body, "mentions": [], "at": "t", "forMe": {}});
        if !reply_to.is_null() {
            m["reply_to"] = reply_to.clone();
        }
        messages.push(m);
    }
    let last = extra.last().map(|e| e.0).unwrap_or(2);
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": last, "mine": [{"member": "W~Gemini", "read_seq": 1}], "messages": messages})];
}

/// 502 兩次（原本＋工作者 10 秒重試）之後，核心到補送時間會去讀群組；回傳 (mark 檔, 這一輪的 harness)
async fn up1828_start(name: &str, extra: impl FnOnce(&EH, &str)) -> (EH, std::path::PathBuf) {
    up1828_start_env(name, &[], extra).await
}

/// 同上，但可以指定假驅動的環境變數（例如讓它回完錯誤後很久才結束行程）
async fn up1828_start_env(name: &str, env: &[(&str, &str)], extra: impl FnOnce(&EH, &str)) -> (EH, std::path::PathBuf) {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), env, "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    let mark = h.work.path().join(name);
    let first = format!("請處理這件事\n@@UP502_FIRST 2 {}", mark.display());
    room_for(&h, vec![(2, &first)]);
    h.core.pull_rooms(now()).await;
    extra(&h, &first); // 補送要等 300 毫秒以上，這之前把「等待期間發生的事」放進群組
    (h, mark)
}

#[tokio::test]
async fn 單號1828_等補送的期間別人用回覆引用這則回了_不補送() {
    let (mut h, mark) = up1828_start("up1828b.txt", |h, first| room_with_followups(h, first, vec![(3, "W~別的視窗", "這件我來", json!({"seq": 2, "from": "W~W-政策"}))])).await;
    tick_wait(&mut h, "記下不補送", |h| h.core.log.recent().iter().any(|l| l.contains("upstream-retry not resent") && l.contains("已經有人回覆這則"))).await;
    tick_for(&mut h, 1500).await;
    assert_eq!(mark_lines(&mark), 2, "{}", h.core.log.recent().join("\n"));
    assert!(!room_bodies(&h).iter().any(|b| b.contains("收到：")), "{:?}", room_bodies(&h));
}

#[tokio::test]
async fn 單號1828_沒人引用這則_目標夥伴之後發了別的話_仍然補送() {
    let (mut h, mark) = up1828_start("up1828c.txt", |h, first| {
        room_with_followups(h, first, vec![
            (3, "W~Gemini", "我手動回了別的事（沒有引用第 2 則）", Value::Null), // 目標夥伴之後發言，但不是回這則
            (4, "W~別的視窗", "另一件事", Value::Null),
            (5, "W~別的視窗", "回的是別則", json!({"seq": 1, "from": "x"})),
        ])
    })
    .await;
    tick_wait(&mut h, "補送成功", |h| room_bodies(h).iter().any(|b| b.contains("收到："))).await;
    assert_eq!(mark_lines(&mark), 3, "共送了三次");
    assert!(!h.core.log.recent().iter().any(|l| l.contains("upstream-retry not resent")), "{}", h.core.log.recent().join("
"));
}

#[tokio::test]
async fn 單號1828_讀群組後台失敗_照常補送() {
    // 群組讀不到（後台回錯）：不能因此漏補送，最壞只是多回一次
    let (mut h, mark) = up1828_start("up1828d.txt", |h, _| h.fr.st.lock().unwrap().rooms = vec![]).await;
    tick_wait(&mut h, "補送成功", |h| room_bodies(h).iter().any(|b| b.contains("收到："))).await;
    assert_eq!(mark_lines(&mark), 3);
    let log = h.core.log.recent().join("\n");
    assert!(log.contains("upstream-retry room_read failed") && log.contains("upstream-retry resent"), "{log}");
}

/// 開新夥伴的本機環境：只有 grok 一個內建通道設定，指令是假的 ACP 工作者
struct QueueFake(std::path::PathBuf);

impl engines::partner_queue::QueueEnv for QueueFake {
    fn config(&self) -> Result<crate::launch::config::LaunchConfig, String> {
        let grok = crate::launch::profiles::Profile { label: "Grok".into(), command: "node".into(), args: vec![fake("fake-acp-worker.mjs")], engine: "acp".into(), mode: crate::launch::profiles::LaunchMode::Background, disabled: false, disabled_reason: String::new() };
        let cwd = crate::launch::config::canonical_launch_cwd(&self.0.to_string_lossy())?;
        Ok(crate::launch::config::LaunchConfig { profiles: [("grok".to_string(), grok)].into_iter().collect(), cwd_allow: vec![cwd], max_per_hour: 6 })
    }
    fn binary_ok(&self, _command: &str) -> bool {
        true
    }
}

/// 接好開新夥伴假環境的引擎組（沒有背景重列、沒有名單定時器），回傳已回報過幾次名單
async fn rig_3029() -> (EH, usize) {
    let mut h = eh(None, &[], "acp", &[]).await;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let ctx = EngineCtx { log: Arc::new(|_| {}), work_dir: h.work.path().to_path_buf(), home: h.home.path().to_path_buf(), agents_file: h.work.path().join("agents.json"), env: Arc::new(h.env.clone()), events: tx.clone(), notify: Arc::new(|_| {}), pids: PidBook::new(h.work.path()), data_dir: None, handoff_dir: None };
    let acp = engines::acp::AcpEngine::new(ctx, None);
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    acp.set_queue_env(Arc::new(QueueFake(cwd.clone())));
    let set = EngineSet::new(vec![Arc::new(acp)], tx);
    (h.set, h.rx) = (set.clone(), rx);
    h.core.set_engines(set.clone());
    set.start();
    roster_now(&mut h).await;
    let before = h.fr.rosters().len();
    (h, before)
}

/// 短時間連開兩位（同一批佇列），只處理引擎事件
async fn open_two_3029(h: &mut EH) {
    let cwd = h.work.path().join("專案");
    let lines: String = ["小格", "小雙"].iter().map(|n| format!("{}\n", json!({ "profile": "grok", "name": n, "cwd": cwd.to_string_lossy() }))).collect();
    std::fs::write(h.work.path().join(engines::partner_queue::QUEUE_FILE), lines).unwrap();
    h.set.poll();
    drain_3029(h).await;
}

async fn drain_3029(h: &mut EH) {
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
}

/// 最後一次回報裡這位的狀態（None＝不在名單上）
fn status_3029(h: &EH, name: &str) -> Option<String> {
    h.last_roster()["agents"].as_array().unwrap().iter().find(|a| a["name"] == name).map(|a| a["status"].as_str().unwrap_or("").to_string())
}

#[tokio::test]
async fn 單號3029_開內建通道工作者_當次就回報名單_不等引擎重列_同一批只報一次() {
    let (mut h, before) = rig_3029().await;
    open_two_3029(&mut h).await;
    for n in ["小格", "小雙"] {
        assert!(status_3029(&h, n).is_some(), "{n} 要在這一次回報裡：{}", h.last_roster());
    }
    assert_eq!(h.fr.rosters().len(), before + 1, "兩位只回報一次");
    assert!(!h.set.refresh_all().await, "背景重列不會再因為同一件事回報第二次");
}

#[tokio::test]
async fn 單號3029_關閉與移除內建通道工作者_當次就回報名單_各只報一次() {
    let (mut h, _) = rig_3029().await;
    open_two_3029(&mut h).await;
    // 開啟那一步不靠這個修正：直接重列一次當起點
    roster_now(&mut h).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    for (name, remove) in [("小格", false), ("小雙", true)] {
        assert_eq!(status_3029(&h, name).as_deref(), Some("idle"), "前提：{name} 在名單上");
        let before = h.fr.rosters().len();
        // 剛開起來可能還在啟動中，會被擋下，等它啟動完
        let t0 = std::time::Instant::now();
        loop {
            let (a, n) = (admin.clone(), name);
            match tokio::task::spawn_blocking(move || if remove { a.remove(n) } else { a.stop(n) }).await.unwrap() {
                Ok(_) => break,
                Err(e) => assert!(e.contains("啟動") && t0.elapsed().as_secs() < 60, "{e}"),
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
        drain_3029(&mut h).await;
        assert_eq!(status_3029(&h, name).as_deref(), if remove { None } else { Some("stopped") }, "{name}：{}", h.last_roster());
        assert_eq!(h.fr.rosters().len(), before + 1, "{name} 只回報一次");
        assert!(!h.set.refresh_all().await, "背景重列不會再回報第二次");
    }
}

#[tokio::test]
async fn 單號2292_再試仍是502_舊驅動還沒結束時補送_不能沿用它而被結案成crash() {
    // 假驅動回完 502 要兩秒才結束行程（模擬機器忙、行程收尾慢）。工作者自己再試的那一輪仍然 502 之後，
    // 補送在 300 毫秒後就來：若工作者還留著那個快結束的驅動，補送會送給它、被它的結束結案成 crash（整套並行時偶發）
    let (mut h, mark) = up1828_start_env("up2292.txt", &[("FAKE_AGY_FAIL_EXIT_MS", "2000"), ("FAKE_AGY_ECHO_PID", "1")], |h, _| h.fr.st.lock().unwrap().rooms = vec![]).await;
    tick_wait(&mut h, "補送成功", |h| room_bodies(h).iter().any(|b| b.contains("收到："))).await;
    let pids: Vec<String> = std::fs::read_to_string(&mark).unwrap().lines().filter(|l| !l.is_empty()).map(String::from).collect();
    assert_eq!(pids.len(), 3, "{}", h.log_text());
    let body = room_bodies(&h).into_iter().find(|b| b.contains("收到：")).unwrap();
    assert!(!body.contains(&format!("(pid={})", pids[1])), "補送沿用了快結束的舊驅動（pid={}）：{body}", pids[1]);
    assert!(!h.log_text().contains("code=crash"), "補送不該被舊驅動的結束拖成 crash：{}", h.log_text());
}
