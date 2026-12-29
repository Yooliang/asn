//! 壓縮 N 次自動交接（#1852）的執行端：本機發起的副本、佇列碰不到本機標記、掃描數次數。沿用上層的假作業系統與 rig。
use super::*;
use crate::bridge::compact::{Ctx, Ledger, Win, LEDGER_FILE};

mod abandon; mod calibrate; mod headless_off;
mod flush;
mod gauge;
mod handoff_text;
mod notice_count; mod shared_with_original; mod chat_note; mod old_closed_mail_3065; mod hold_notice; mod one_transcript_4164;

fn write_compacts(r: &Rig, after: usize) {
    let dir = r.projects.join("D--Github-工作");
    std::fs::create_dir_all(&dir).unwrap();
    let iso = |ms: u64| format!("{}.000Z", crate::quota_core::iso_secs(ms as i64).trim_end_matches('Z'));
    let mut text = json!({ "type": "user", "cwd": r.work.to_string_lossy() }).to_string() + "\n";
    text += &(json!({ "type": "system", "subtype": "compact_boundary", "timestamp": iso(500) }).to_string() + "\n");
    for i in 0..after {
        text += &(json!({ "type": "system", "subtype": "compact_boundary", "timestamp": iso(NOW + 1000 * i as u64) }).to_string() + "\n");
    }
    std::fs::write(dir.join("sid-220.jsonl"), text).unwrap();
}

#[test]
fn 掃描數出開窗之後的壓縮次數_受保護與別人的視窗不在清單() {
    let r = rig(Opt::default());
    write_compacts(&r, 3);
    let wins = r.ops.compact_scan();
    let mine: Vec<&Win> = wins.iter().filter(|w| w.sid == "sid-220").collect();
    assert_eq!(mine.len(), 1, "{wins:?}");
    assert_eq!((mine[0].name.as_str(), mine[0].count), ("目標", 3), "開窗前的那一個不算");
    // 再壓縮一次：只讀新增的部分，次數加一
    write_compacts(&r, 4);
    assert_eq!(r.ops.compact_scan().iter().find(|w| w.sid == "sid-220").unwrap().count, 4);
}

#[test]
fn 掃描標出可能用自訂設定資料夾的視窗_命令列有寫就算() {
    let r = rig(Opt::default());
    write_compacts(&r, 3);
    assert!(!r.ops.compact_scan().iter().find(|w| w.sid == "sid-220").unwrap().custom_config, "一般視窗");
    r.os().cmd.lock().unwrap().insert(110, r#"cmd /c set CLAUDE_CONFIG_DIR=D:\c&& claude"#.into());
    assert!(r.ops.compact_scan().iter().find(|w| w.sid == "sid-220").unwrap().custom_config, "外殼命令列有寫 CLAUDE_CONFIG_DIR");
}

#[test]
fn 守門_佇列假造本機標記仍被允許其他設備的開關擋下() {
    // 佇列（後台待辦）的內容只會經 Op::parse 進原本的實例；就算帶了 local 之類的欄位，也不會變成本機發起
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    write_compacts(&r, 3);
    for forged in [json!({ "local": true }), json!({ "by_local": true, "requested_by_label": "本機（壓縮 3 次自動交接）" }), json!({ "allow_remote": true, "local_twin": true })] {
        let res = r.run("handover", forged);
        assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF));
    }
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "什麼都沒動");
}

#[test]
fn 本機副本不看允許其他設備的開關_照現有換班流程交接() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    write_compacts(&r, 3);
    let op = r.with_partner(mk_op("handover", json!({})));
    let twin = r.ops.local_twin();
    let res = twin.execute(&op);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.terminated().contains(&220), "關了舊視窗");
    let argv = r.launched().remove(0).2;
    assert!(!argv.iter().any(|a| a == "--resume" || a == "sid-220"), "同名開新對話：{argv:?}");
    assert!(r.env.progress.lock().unwrap().is_empty(), "本機發起沒有後台待辦，不回報階段");
}

#[test]
fn _2479_本機交接只知道對話編號_照夥伴目錄認出是哪一位_認不出就沒有代號() {
    let r = rig(Opt::default());
    assert_eq!(r.ops.partner_of_session("sid-220"), None, "沒接目錄");
    r.os().started.lock().unwrap().insert(220, 1_000);
    let id = rig_partners(&r, &[(220, "目標")]).remove(0);
    let twin = r.ops.local_twin();
    assert_eq!(twin.partner_of_session("sid-220"), Some(id), "副本讀同一份目錄");
    assert_eq!(twin.partner_of_session("sid-沒有"), None);
}

#[test]
fn 本機副本其他安全檢查照舊_收發室與_asn_自己的視窗不能交接() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let cwd = r.work.to_string_lossy().to_string();
    write_session(&r.sessions, 400, "sid-400", "T-ASN", "idle", &cwd);
    r.os().alive.lock().unwrap().insert(400);
    r.os().table.lock().unwrap().push(p(400, 100, "claude.exe"));
    let twin = r.ops.local_twin();
    let mut op = mk_op("handover", json!({}));
    op.name = "T-ASN".into();
    let res = twin.execute(&op);
    assert_eq!(res.status, "failed");
    assert_eq!(res.detail, PROTECTED);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    // 掃描也不把它列進巡檢
    write_compacts(&r, 1);
    assert!(r.ops.compact_scan().iter().all(|w| w.name != "T-ASN"));
}

#[tokio::test]
async fn 守門_後台_pull_拿到帶本機標記的待辦_仍被當成遠端() {
    // 走真正的 pull 路徑：後台回傳的待辦帶 local:true 也不會變成本機發起，照樣被「允許其他設備」的開關擋下
    let st = Arc::new(Mutex::new(Srv::default()));
    st.lock().unwrap().ops = vec![json!({ "id": "f1", "name": "目標", "op": "handover", "local": true, "by_local": true, "requested_by": "U1", "requested_by_label": "本機（壓縮 3 次自動交接）", "created_at": "t" })];
    let r = rig_with_server(Opt { allow_first: 0, ..Opt::default() }, st.clone());
    write_compacts(&r, 3);
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    assert_eq!(res.len(), 1, "{res:?}");
    assert_eq!((res[0]["status"].as_str(), res[0]["detail"].as_str()), (Some("failed"), Some(CONSENT_OFF)), "{res:?}");
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "什麼都沒動");
}

// ================================================================================================
// #2705 壓縮自動交接「快滿就叫」：從外掛狀態檔讀用量、每一輪只叫一次、存檔、通知帶設定的次數（狀態機本身見 bridge/compact/tests_retry.rs）
// ================================================================================================

/// 額度固定夠（不讀這台機器上真的額度）
fn quota_ok(_now: i64) -> (crate::bridge::compact::Quota, Option<String>) {
    (crate::bridge::compact::Quota::Known { five: 62.0, week: 55.0 }, None)
}

/// 假後台：只收 compact_notice，把收到的內容記下來，回 `{notify:"sent"}`
fn start_notice_srv(got: Arc<Mutex<Vec<Value>>>) -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for mut c in l.incoming().flatten() {
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let (head_end, len) = loop {
                let n = c.read(&mut tmp).unwrap_or(0);
                if n == 0 {
                    break (0, 0);
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                    break (i + 4, head.lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0));
                }
            };
            while head_end > 0 && buf.len() < head_end + len {
                let n = c.read(&mut tmp).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let action = head.lines().next().unwrap_or("").split("action=").nth(1).unwrap_or("").split(&['&', ' '][..]).next().unwrap_or("").to_string();
            let body: Value = serde_json::from_slice(&buf[head_end..(head_end + len).min(buf.len())]).unwrap_or(Value::Null);
            let (code, out) = if action == "compact_notice" {
                got.lock().unwrap().push(body);
                (200, json!({ "ok": true, "notify": "sent" }))
            } else {
                (404, json!({}))
            };
            let text = out.to_string();
            let _ = write!(c, "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
        }
    });
    url
}

fn rig_notice(o: Opt, got: Arc<Mutex<Vec<Value>>>) -> Rig {
    let mut r = rig(o);
    let relay = Arc::new(Relay::new(start_notice_srv(got), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync> = Arc::new(|_, pid| pid == 777);
    r.ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), OpsDirs { sessions: (&r.sessions).into(), status: r.status.clone(), control: r.control.clone(), projects: (&r.projects).into() }, protect);
    register_partner(&r);
    r
}

/// 夥伴目錄裡要有這一位：自動交接是照對話編號向目錄查是哪一位，查不到交接就做不起來（失敗的原因會變成「找不到夥伴」，不是真正的情況）
fn register_partner(r: &Rig) {
    r.os().started.lock().unwrap().insert(220, 1_000);
    rig_partner(r, "目標");
}

/// 上次留在硬碟上的紀錄（版本 2、`s:<對話編號>` 當鍵）：最後一次叫是在第 `round` 輪
fn seed_ledger(file: &Path, round: u32, at: u64) {
    let body = json!({ "version": 2, "entries": { "s:sid-220": { "round": round, "at": at, "done": false } } });
    std::fs::write(file, body.to_string()).unwrap();
}

/// 外掛狀態檔（`<對話編號>.json`）：用量是壓縮窗（預設 40 萬）的 `pct`%、寫入時間 `at`、外掛讀那個用量的時間 ctxAt（和 `at` 同一刻）；
/// 沒給 pct 就不帶用量欄位。形狀照真的外掛：`limit` 是模型的完整視窗 100 萬、`percent` 是對它算的（拿它算就是修之前的錯誤算法）。
/// 壓縮標記在 NOW＋1000×序號（見 `write_compacts`）
fn write_status(r: &Rig, pct: Option<f64>, at: u64) {
    std::fs::create_dir_all(&r.status).unwrap();
    let mut v = json!({ "sessionId": "sid-220", "state": "idle", "detail": "", "at": at, "turnId": "", "plugin": "asn@test" });
    if let Some(p) = pct {
        let used = (p / 100.0 * crate::compact_window::DEFAULT_WINDOW as f64).round();
        v["context"] = json!({ "used": used, "limit": 1_000_000, "percent": used / 10_000.0 });
        v["ctxAt"] = json!(at);
    }
    std::fs::write(r.status.join("sid-220.json"), v.to_string()).unwrap();
}

fn ledger_entry(file: &Path) -> Value {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    v["entries"]["s:sid-220"].clone()
}

async fn wait_for(f: impl Fn() -> bool) -> bool {
    for _ in 0..200 {
        if f() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    f()
}

const MIN: u64 = 60_000;

fn scanned(r: &Rig) -> Win {
    r.ops.compact_scan().into_iter().find(|w| w.sid == "sid-220").unwrap()
}

#[test]
fn _2705_掃描從外掛狀態檔讀用量與寫入時間_壓縮標記時間也帶出來() {
    let r = rig(Opt::default());
    write_compacts(&r, 3); // 開窗之後的壓縮標記在 NOW、NOW＋1 秒、NOW＋2 秒
    write_status(&r, Some(93.4), NOW + 60_000);
    let w = scanned(&r);
    assert_eq!(w.context, Some(Ctx { pct: 93, at: NOW + 60_000 }), "用量四捨五入成整數，讀取時間原樣帶出");
    assert_eq!(w.last_compact_ms, NOW + 2000, "最近一筆壓縮標記的時間（開窗前的那一筆不算）");
    assert_eq!(w.count, 3);
}

#[test]
fn _2705_掃描讀不到用量就是_none_沒有狀態檔_沒有用量欄位_過期_已結束() {
    // 沒有狀態檔
    let r = rig(Opt::default());
    write_compacts(&r, 3);
    assert_eq!(scanned(&r).context, None, "沒有狀態檔");
    // 有狀態檔但沒有用量欄位
    write_status(&r, None, NOW + 60_000);
    assert_eq!(scanned(&r).context, None, "沒有用量欄位");
    // 狀態檔超過 30 分鐘沒更新（名單用的同一個效期）
    write_status(&r, Some(95.0), NOW - 31 * MIN);
    assert_eq!(scanned(&r).context, None, "過期");
    // 外掛在 session 結束時寫的「已結束」：不採用
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(r.status.join("sid-220.json")).unwrap()).unwrap();
    v["at"] = json!(NOW + 60_000);
    v["detail"] = json!("已結束");
    std::fs::write(r.status.join("sid-220.json"), v.to_string()).unwrap();
    assert_eq!(scanned(&r).context, None, "已結束");
    // 負數、亂填的：當沒有（超過 100 的另有一條測試：夾成 100，見 `_2705_用量超過一百_觸發判斷夾成一百_名單顯示不動`）
    write_status(&r, Some(-5.0), NOW + 60_000);
    assert_eq!(scanned(&r).context, None, "用量不合格");
}

#[tokio::test]
async fn _2705_用量超過一百_觸發判斷與名單顯示都夾成一百() {
    // 用量爆掉（算到 101、150）的視窗最該叫它交接：夾成 100 當作快滿，不是當讀不到（讀不到會退回壓縮完才叫，晚了一整輪）
    for over in [101.0, 150.0] {
        let got = Arc::new(Mutex::new(Vec::new()));
        let r = rig_notice(Opt::default(), got.clone());
        write_compacts(&r, 1); // 第 2 輪、N=2：只壓縮過 1 次，退回壓縮完才叫的話這裡不會叫
        write_status(&r, Some(over), NOW + 60_000);
        assert_eq!(scanned(&r).context, Some(Ctx { pct: 100, at: NOW + 60_000 }), "讀到 {over}：夾成 100");
        let file = r.tmp.path().join(LEDGER_FILE);
        r.ops.set_compact_store(file.clone());
        r.env.write_on_tell.store(false, Ordering::SeqCst);
        r.ops.compact_round(true, 2, 80, quota_ok).await;
        assert_eq!(ledger_entry(&file)["round"], json!(2), "讀到 {over}：第 2 輪用量到頂，照叫");
        assert!(wait_for(|| r.env.told.lock().unwrap().len() == 1).await, "讀到 {over}：請視窗寫交接：{:?}", r.log.recent());
    }
    // 名單顯示也一樣夾成 100：用量比壓縮窗大是正常的（還沒吃到新設定的舊視窗），不是壞資料，名單不能因此把它藏起來
    let w = crate::compact_window::DEFAULT_WINDOW;
    assert_eq!(crate::bridge::roster::context_pct(&json!({ "context": { "used": 404_000, "limit": 1_000_000 } }), w), Some(100)); assert_eq!(crate::bridge::roster::context_pct(&json!({ "context": { "used": 400_000, "limit": 1_000_000 } }), w), Some(100)); assert_eq!(crate::bridge::roster::context_counts(&json!({ "context": { "used": 112_000, "limit": 1_000_000 } }), w), (Some(28), Some(112_000), Some(w)));
    assert_eq!(crate::bridge::roster::context_counts(&json!({}), w), (None, None, None)); assert_eq!(crate::bridge::roster::context_counts(&json!({ "context": { "limit": 1_000_000 } }), w), (None, None, None));
}

#[tokio::test]
async fn _2705_巡檢裡出了意外_這一輪略過_寫進_log_下一輪照常() {
    fn quota_boom(_now: i64) -> (crate::bridge::compact::Quota, Option<String>) {
        panic!("額度讀取炸了")
    }
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 3); // 輪數到了 N，會去讀額度
    r.ops.compact_round(true, 2, 80, quota_boom).await;
    assert!(r.log.has("巡檢出了意外"), "不准靜默地吞：{:?}", r.log.recent());
    assert!(r.env.told.lock().unwrap().is_empty(), "這一輪略過：沒有請視窗寫交接");
    // 下一輪（限速歸零）照常巡、照常叫
    r.ops.compact_rewind_throttle();
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await, "下一輪要能正常交接：{:?}", r.log.recent());
}

#[tokio::test]
async fn _2705_第二輪到門檻就叫_沒成功寄失敗信_信裡帶設定的次數_紀錄叫的當下就存() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1); // 只壓縮過 1 次＝第 2 輪，設定是 N=2
    write_status(&r, Some(93.0), NOW + 60_000); // 壓縮之後外掛重寫過、用量 93%
    r.env.write_on_tell.store(false, Ordering::SeqCst); // 舊視窗忙，交接檔一直沒寫出來
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    // 叫的當下就存了（第 2 輪），不用等交接做完
    assert_eq!(ledger_entry(&file), json!({ "round": 2, "at": NOW, "done": false }));
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?} / {:?}", got.lock().unwrap(), r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["window"].as_str(), b["count"].as_u64(), b["n"].as_u64()), (Some("remind_failed_retry"), Some("目標"), Some(1), Some(2)), "{b}");
    assert!(r.log.has("等了很久"), "失敗的原因要是舊視窗沒寫完交接檔，不是別的：{:?}", r.log.recent());
    assert!(r.terminated().is_empty(), "沒寫完不關舊視窗");
}

#[tokio::test]
async fn _2705_讀不到用量的視窗_壓縮了十六次才叫_信裡的次數是實際壓縮的_紀錄記第十七輪() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 16); // 沒有狀態檔：退回壓縮完才叫
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert_eq!(ledger_entry(&file), json!({ "round": 17, "at": NOW, "done": false }));
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["count"].as_u64(), b["n"].as_u64()), (Some("remind_failed_retry"), Some(16), Some(2)), "{b}");
}

#[tokio::test]
async fn _2705_交接成功的信也帶設定的次數_紀錄記成已交接() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["count"].as_u64(), b["n"].as_u64(), b["pct"].as_u64()), (Some("auto"), Some(3), Some(2), Some(62)), "{b}");
    assert!(wait_for(|| ledger_entry(&file)["done"] == json!(true)).await, "{}", ledger_entry(&file));
}

#[tokio::test]
async fn _2705_上一輪叫過沒成功_進下一輪到門檻照叫_每一輪失敗都寄一封_log_放對話編號() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 2); // 第 3 輪
    write_status(&r, Some(92.0), NOW + 60_000);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 3 * 60 * MIN); // 上次是在第 2 輪叫的（重開 ASN 後讀回來）
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert_eq!(ledger_entry(&file)["round"], json!(3), "第 3 輪到門檻：照叫");
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "第 3 輪沒成功也寄一封：{:?}", r.log.recent());
    assert_eq!(got.lock().unwrap()[0]["kind"], json!("remind_failed_retry"));
    let line = r.log.recent().into_iter().find(|l| l.contains("第 3 輪叫了沒成功")).expect("要有一行寫這一輪沒成功");
    assert!(line.contains("session=sid-220") && !line.contains("目標"), "這句 log 放對話編號、不放視窗名原文：{line}");
    assert!(r.log.has("等了很久"), "失敗的原因是舊視窗沒寫完交接檔：{:?}", r.log.recent());
}

#[tokio::test]
async fn _2705_同一輪叫過就不再叫_重開_asn_後也一樣() {
    // 第 2 輪（壓縮過 1 次）用量 95%，紀錄寫「第 2 輪叫過」（重開 ASN 後從硬碟讀回來）：什麼都不做
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(95.0), NOW + 60_000);
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 60 * MIN);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert_eq!(ledger_entry(&file), json!({ "round": 2, "at": NOW - 60 * MIN, "done": false }), "紀錄原封不動");
    assert!(r.env.told.lock().unwrap().is_empty(), "這一輪已經叫過：沒有請視窗寫交接");
    let mails = got.lock().unwrap().clone();
    assert!(mails.is_empty(), "也不寄信：{mails:?}");
}

#[tokio::test]
async fn _2705_輪數沒到或用量不到門檻或讀數是壓縮前的舊值_都不叫() {
    // (已壓縮幾次, 用量, 狀態檔寫入時間, 說明)：壓縮標記最晚在 NOW＋1000×(次數−1)
    let below = f64::from(crate::bridge::compact::CONTEXT_CALL_PCT - 1);
    let cases: [(usize, f64, u64, &str); 4] = [
        (0, 95.0, NOW + 60_000, "第 1 輪到 95%，輪數還沒到 N=2"),
        (1, below, NOW + 60_000, "第 2 輪但用量差一個百分點到門檻"),
        (1, 95.0, NOW - 1000, "讀數比最近一筆壓縮標記還舊（壓縮前的舊值）"),
        (3, 50.0, NOW + 60_000, "已壓縮 3 次但這一輪用量才 50%：有讀數就看用量，不退回壓縮完才叫"),
    ];
    for (n, pct, at, what) in cases {
        let got = Arc::new(Mutex::new(Vec::new()));
        let r = rig_notice(Opt::default(), got.clone());
        write_compacts(&r, n);
        write_status(&r, Some(pct), at);
        let file = r.tmp.path().join(LEDGER_FILE);
        r.ops.set_compact_store(file.clone());
        r.ops.compact_round(true, 2, 80, quota_ok).await;
        assert!(r.env.told.lock().unwrap().is_empty(), "{what}：沒有請視窗寫交接");
        assert!(!file.exists(), "{what}：沒叫就沒有紀錄");
        let mails = got.lock().unwrap().clone();
        assert!(mails.is_empty(), "{what}：也不寄信：{mails:?}");
    }
}

#[tokio::test]
async fn _2705_讀不到用量退回壓縮完才叫_狀態檔過期也算讀不到() {
    // 沒有狀態檔、或狀態檔過期：已壓縮次數 ≥ N 才叫（叫了就有紀錄，紀錄是叫的當下同步存的），沒到就不叫
    for (n, stale, want) in [(1usize, false, false), (2, false, true), (2, true, true)] {
        let r = rig(Opt::default());
        register_partner(&r);
        write_compacts(&r, n);
        if stale {
            write_status(&r, Some(10.0), NOW - 31 * MIN);
        }
        let file = r.tmp.path().join(LEDGER_FILE);
        r.ops.set_compact_store(file.clone());
        r.ops.compact_round(true, 2, 80, quota_ok).await;
        assert_eq!(file.exists(), want, "已壓縮 {n} 次、狀態檔過期={stale}");
        if want {
            assert_eq!(ledger_entry(&file)["round"], json!(n + 1), "叫的是第 {} 輪", n + 1);
        }
    }
}

#[tokio::test]
async fn _2705_額度不夠只提醒_不消耗該輪() {
    fn quota_low(_now: i64) -> (crate::bridge::compact::Quota, Option<String>) {
        (crate::bridge::compact::Quota::Known { five: 8.0, week: 90.0 }, None)
    }
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 1);
    write_status(&r, Some(94.0), NOW + 60_000);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, 80, quota_low).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["reason"].as_str(), b["pct"].as_u64()), (Some("remind_quota"), Some("5 小時"), Some(8)), "{b}");
    assert!(r.env.told.lock().unwrap().iter().all(|(_, text)| !text.contains("請把交接寫到")), "額度不夠：沒有請視窗換班");
    // 只提醒不算叫過（round 還是 0），但「這一輪提醒過了」要存下來：ASN 重開後同一輪不會再寄第二封
    assert_eq!(ledger_entry(&file), json!({ "round": 0, "at": NOW, "done": false, "mailed": 2 }));
}

#[tokio::test]
async fn _2705_存檔壞了當沒有_記進_log_照常交接並重寫一份好的() {
    let r = rig(Opt::default());
    register_partner(&r);
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    std::fs::write(&file, "{壞掉的").unwrap();
    r.ops.set_compact_store(file.clone());
    assert!(r.log.has("存檔壞了，當作都還沒叫過"), "{:?}", r.log.recent());
    r.ops.compact_round(true, 3, 80, quota_ok).await;
    assert_eq!(ledger_entry(&file)["round"], json!(4), "當作新的：照常叫（已壓縮 3 次＝第 4 輪），並重寫成好的檔");
}

#[tokio::test]
async fn _2705_存檔暫時讀不到_記一句_log_照常用記憶體交接_但不覆蓋原本的好檔() {
    let r = rig(Opt::default());
    register_partner(&r);
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 4 * 60 * MIN); // 檔案其實是好的：第 2 輪叫過
    let before = std::fs::read_to_string(&file).unwrap();
    // 開機時剛好被防毒軟體鎖著：這個行程讀不到（用注入的讀檔結果造出來，不靠各平台的鎖檔）
    let busy = |_: &Path| -> std::io::Result<String> { Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)) };
    r.ops.set_compact_store_with(file.clone(), Ledger::load_with(&file, &busy));
    assert!(r.log.has("暫時讀不到") && r.log.has("不覆蓋"), "不准靜默：{:?}", r.log.recent());
    r.ops.compact_round(true, 3, 80, quota_ok).await;
    assert!(wait_for(|| r.log.has("交接「目標」完成")).await, "存檔讀不到也要照常交接：{:?}", r.log.recent());
    // 交接收尾那一次存檔也跑完了才往下看：收尾存完才寄「已自動交接」那封信，信的 log 一出現就是收尾做完了
    assert!(wait_for(|| r.log.has("compact-notice")).await, "收尾沒做完：{:?}", r.log.recent());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), before, "好檔不能被蓋掉：第 2 輪叫過的紀錄要留給下次重啟");
    assert_eq!(r.log.count("存不下「自動交接叫過哪一輪」的紀錄"), 1, "不寫檔這件事也記一次 log：{:?}", r.log.recent());
    assert!(!r.terminated().is_empty(), "舊視窗照樣關了");
}

#[tokio::test]
async fn _2705_上次存的紀錄重開後讀得回來() {
    let r = rig(Opt::default());
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 60 * MIN);
    r.ops.set_compact_store(file);
    assert!(r.log.has("讀回 1 個對話的自動交接紀錄"), "{:?}", r.log.recent());
}

#[tokio::test]
async fn _2705_存不下來只記一次_不擋交接() {
    let r = rig(Opt::default());
    register_partner(&r);
    write_compacts(&r, 3);
    // 上層是個檔案，建不了資料夾，存檔必定失敗
    let blocker = r.tmp.path().join("擋路的檔案");
    std::fs::write(&blocker, "x").unwrap();
    r.ops.set_compact_store(blocker.join(LEDGER_FILE));
    r.ops.compact_round(true, 3, 80, quota_ok).await;
    assert!(wait_for(|| r.log.has("交接「目標」完成")).await, "存不下來也要照常交接：{:?}", r.log.recent());
    assert_eq!(r.log.count("存不下「自動交接叫過哪一輪」的紀錄"), 1, "同一個毛病只記一次：{:?}", r.log.recent());
    assert!(!r.terminated().is_empty(), "舊視窗照樣關了");
}

#[tokio::test]
async fn _8734_時間往回調_巡檢下一輪就跑_不等時鐘追上() {
    let r = rig_notice(Opt::default(), Arc::new(Mutex::new(Vec::new())));
    write_compacts(&r, 3);
    r.ops.compact_ran_at(NOW + 8 * 3_600_000);
    r.ops.compact_round(true, 2, 80, quota_ok).await;
    assert!(wait_for(|| !r.env.told.lock().unwrap().is_empty()).await, "{:?}", r.log.recent());
}
