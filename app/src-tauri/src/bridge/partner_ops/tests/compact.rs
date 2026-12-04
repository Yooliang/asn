//! 壓縮 N 次自動交接（#1852）的執行端：本機發起的副本、佇列碰不到本機標記、掃描數次數。沿用上層的假作業系統與 rig。
use super::*;
use crate::bridge::compact::{Ledger, Win, LEDGER_FILE};

/// 把 sid-220 的對話紀錄寫進 projects：n 個開窗之後的壓縮標記，另有 1 個開窗之前的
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
// #2705 自動交接失敗後的再試：從 session 檔讀閒置、存檔、通知帶設定的次數（狀態機本身見 bridge/compact/tests_retry.rs）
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
    r.ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), OpsDirs { sessions: r.sessions.clone(), status: r.status.clone(), control: r.control.clone(), projects: r.projects.clone() }, protect);
    register_partner(&r);
    r
}

/// 夥伴目錄裡要有這一位：自動交接是照對話編號向目錄查是哪一位，查不到交接就做不起來（失敗的原因會變成「找不到夥伴」，不是真正的情況）
fn register_partner(r: &Rig) {
    r.os().started.lock().unwrap().insert(220, 1_000);
    rig_partner(r, "目標");
}

/// 上次留在硬碟上的紀錄（版本 2、`s:<對話編號>` 當鍵）
fn seed_ledger(file: &Path, tries: u32, at: u64, count: u32) {
    let body = json!({ "version": 2, "entries": { "s:sid-220": { "tries": tries, "at": at, "count": count, "done": false } } });
    std::fs::write(file, body.to_string()).unwrap();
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

#[test]
fn _2705_掃描從_session_檔的_status_讀閒置_只有明確_idle_才算() {
    for (status, want) in [("idle", true), ("busy", false), ("waiting", false)] {
        let r = rig(Opt { status, ..Opt::default() });
        write_compacts(&r, 3);
        let wins = r.ops.compact_scan();
        assert_eq!(wins.iter().find(|w| w.sid == "sid-220").unwrap().idle, want, "status={status}");
    }
    // 沒有 status 欄位的 session 檔（舊版 Claude 寫的）：不能當閒置
    let r = rig(Opt::default());
    write_compacts(&r, 3);
    let j = json!({ "pid": 220, "sessionId": "sid-220", "name": "目標", "cwd": r.work.to_string_lossy(), "kind": "interactive", "startedAt": 1220 });
    std::fs::write(r.sessions.join("220.json"), j.to_string()).unwrap();
    assert!(!r.ops.compact_scan().iter().find(|w| w.sid == "sid-220").unwrap().idle);
}

#[tokio::test]
async fn _2705_第一次自動交接沒成功_寄之後會再試的信_信裡帶設定的次數_紀錄開始試就存() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 16); // 壓縮了 16 次，設定是 2 次
    r.env.write_on_tell.store(false, Ordering::SeqCst); // 舊視窗忙，交接檔一直沒寫出來
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, quota_ok).await;
    // 開始試的當下就存了，不用等交接做完
    assert_eq!(ledger_entry(&file), json!({ "tries": 1, "at": NOW, "count": 16, "done": false }));
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?} / {:?}", got.lock().unwrap(), r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["window"].as_str(), b["count"].as_u64(), b["n"].as_u64()), (Some("remind_failed_retry"), Some("目標"), Some(16), Some(2)), "{b}");
    assert!(r.log.has("等了很久"), "失敗的原因要是舊視窗沒寫完交接檔，不是別的：{:?}", r.log.recent());
    assert!(r.terminated().is_empty(), "沒寫完不關舊視窗");
}

#[tokio::test]
async fn _2705_交接成功的信也帶設定的次數_紀錄記成已交接() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 2, quota_ok).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["count"].as_u64(), b["n"].as_u64(), b["pct"].as_u64()), (Some("auto"), Some(3), Some(2), Some(62)), "{b}");
    assert!(wait_for(|| ledger_entry(&file)["done"] == json!(true)).await, "{}", ledger_entry(&file));
}

#[tokio::test]
async fn _2705_上次沒成功_視窗閒下來又壓縮過_就再試_第二次失敗只留記錄不寄信() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 4);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 1, NOW - 60 * MIN, 3); // 一小時前、壓縮 3 次時試過一次
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 3, quota_ok).await;
    assert_eq!(ledger_entry(&file)["tries"], json!(2), "又試了一次");
    assert!(wait_for(|| r.log.has("第 2 次沒成功")).await, "{:?}", r.log.recent());
    let line = r.log.recent().into_iter().find(|l| l.contains("第 2 次沒成功")).unwrap();
    assert!(line.contains("session=sid-220") && !line.contains("目標"), "這句 log 放對話編號、不放視窗名原文：{line}");
    assert!(r.log.has("等了很久"), "失敗的原因是舊視窗沒寫完交接檔：{:?}", r.log.recent());
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    assert!(got.lock().unwrap().is_empty(), "第 2 次失敗不寄信：{:?}", got.lock().unwrap());
}

#[tokio::test]
async fn _2705_第三次還是沒成功_寄試了三次還會繼續試的信_第四次起照樣再試但不寄信() {
    let got = Arc::new(Mutex::new(Vec::new()));
    let r = rig_notice(Opt::default(), got.clone());
    write_compacts(&r, 5);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 4 * 60 * MIN, 4);
    r.ops.set_compact_store(file.clone());
    r.ops.compact_round(true, 3, quota_ok).await;
    assert!(wait_for(|| got.lock().unwrap().len() == 1).await, "{:?}", r.log.recent());
    let b = got.lock().unwrap()[0].clone();
    assert_eq!((b["kind"].as_str(), b["n"].as_u64()), (Some("remind_failed_again"), Some(3)), "{b}");
    assert!(r.log.has("等了很久") && !r.log.has("已試滿"), "{:?}", r.log.recent());
    assert_eq!(ledger_entry(&file)["tries"], json!(3));
    // 已經試過 3 次（重開 ASN 後讀回來）：壓縮再多次、隔夠久、視窗閒著，照樣再試第 4 次——沒有次數上限；失敗了只留記錄，不再寄信
    let r2 = rig_notice(Opt::default(), got.clone());
    write_compacts(&r2, 9);
    r2.env.write_on_tell.store(false, Ordering::SeqCst);
    let file2 = r2.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file2, 3, NOW - 24 * 60 * MIN, 5);
    r2.ops.set_compact_store(file2.clone());
    r2.ops.compact_round(true, 3, quota_ok).await;
    assert_eq!(ledger_entry(&file2)["tries"], json!(4), "第 4 次照樣試");
    assert!(wait_for(|| r2.log.has("第 4 次沒成功")).await, "{:?}", r2.log.recent());
    assert!(!r2.env.told.lock().unwrap().is_empty(), "有請視窗寫交接");
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    // 先把信的清單複製出來再比：assert_eq! 的左邊暫時值會一直握著鎖到整個比較結束，失敗訊息再去鎖同一把就卡死（測試掛住而不是變紅）
    let mails = got.lock().unwrap().clone();
    assert_eq!(mails.len(), 1, "第 4 次失敗不寄信（只有前面第 3 次那一封）：{mails:?}");
}

#[tokio::test]
async fn _2705_上次沒成功_沒有又壓縮或視窗還在忙或離上次不到三十分鐘_都不再試_試過幾次都一樣() {
    // 三樣條件缺一不試；試過 1、3、5 次的視窗都一樣（沒有次數上限，但三樣條件也不會因為試過很多次就放寬）
    for tries in [1u32, 3, 5] {
        for (status, ago, extra) in [("busy", 60 * MIN, "視窗在忙"), ("waiting", 60 * MIN, "視窗在等人回答"), ("idle", 10 * MIN, "離上次才十分鐘")] {
            let got = Arc::new(Mutex::new(Vec::new()));
            let r = rig_notice(Opt { status, ..Opt::default() }, got.clone());
            write_compacts(&r, 4);
            let file = r.tmp.path().join(LEDGER_FILE);
            seed_ledger(&file, tries, NOW - ago, 3);
            r.ops.set_compact_store(file.clone());
            r.ops.compact_round(true, 3, quota_ok).await;
            assert_eq!(ledger_entry(&file)["tries"], json!(tries), "試過 {tries} 次、{extra}：不再試");
            assert!(r.env.told.lock().unwrap().is_empty(), "試過 {tries} 次、{extra}：沒有請視窗寫交接");
            assert!(got.lock().unwrap().is_empty(), "試過 {tries} 次、{extra}：也不寄信");
        }
        // 壓縮次數沒有比上次試的時候多（閒置、隔很久也一樣）
        let got = Arc::new(Mutex::new(Vec::new()));
        let r = rig_notice(Opt::default(), got.clone());
        write_compacts(&r, 4);
        let file = r.tmp.path().join(LEDGER_FILE);
        seed_ledger(&file, tries, NOW - 4 * 60 * MIN, 4);
        r.ops.set_compact_store(file.clone());
        r.ops.compact_round(true, 3, quota_ok).await;
        assert_eq!(ledger_entry(&file)["tries"], json!(tries), "試過 {tries} 次、沒有又多壓縮：不再試");
        assert!(r.env.told.lock().unwrap().is_empty() && got.lock().unwrap().is_empty(), "試過 {tries} 次、沒有又多壓縮：什麼都沒動");
    }
}

#[tokio::test]
async fn _2705_存檔壞了當沒有_記進_log_照常交接並重寫一份好的() {
    let r = rig(Opt::default());
    register_partner(&r);
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    std::fs::write(&file, "{壞掉的").unwrap();
    r.ops.set_compact_store(file.clone());
    assert!(r.log.has("存檔壞了，當作都還沒試過"), "{:?}", r.log.recent());
    r.ops.compact_round(true, 3, quota_ok).await;
    assert_eq!(ledger_entry(&file)["tries"], json!(1), "當作新的：照常試第 1 次，並重寫成好的檔");
}

#[tokio::test]
async fn _2705_存檔暫時讀不到_記一句_log_照常用記憶體交接_但不覆蓋原本的好檔() {
    let r = rig(Opt::default());
    register_partner(&r);
    write_compacts(&r, 3);
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 4 * 60 * MIN, 1); // 檔案其實是好的：已經試過 2 次
    let before = std::fs::read_to_string(&file).unwrap();
    // 開機時剛好被防毒軟體鎖著：這個行程讀不到（用注入的讀檔結果造出來，不靠各平台的鎖檔）
    let busy = |_: &Path| -> std::io::Result<String> { Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)) };
    r.ops.set_compact_store_with(file.clone(), Ledger::load_with(&file, &busy));
    assert!(r.log.has("暫時讀不到") && r.log.has("不覆蓋"), "不准靜默：{:?}", r.log.recent());
    r.ops.compact_round(true, 3, quota_ok).await;
    assert!(wait_for(|| r.log.has("交接「目標」完成")).await, "存檔讀不到也要照常交接：{:?}", r.log.recent());
    tokio::time::sleep(std::time::Duration::from_millis(150)).await; // 交接收尾那一次存檔也跑完
    assert_eq!(std::fs::read_to_string(&file).unwrap(), before, "好檔不能被蓋掉：試過 2 次的紀錄要留給下次重啟");
    assert_eq!(r.log.count("存不下「自動交接試過幾次」的紀錄"), 1, "不寫檔這件事也記一次 log：{:?}", r.log.recent());
    assert!(!r.terminated().is_empty(), "舊視窗照樣關了");
}

#[tokio::test]
async fn _2705_上次存的紀錄重開後讀得回來() {
    let r = rig(Opt::default());
    let file = r.tmp.path().join(LEDGER_FILE);
    seed_ledger(&file, 2, NOW - 60 * MIN, 4);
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
    r.ops.compact_round(true, 3, quota_ok).await;
    assert!(wait_for(|| r.log.has("交接「目標」完成")).await, "存不下來也要照常交接：{:?}", r.log.recent());
    assert_eq!(r.log.count("存不下「自動交接試過幾次」的紀錄"), 1, "同一個毛病只記一次：{:?}", r.log.recent());
    assert!(!r.terminated().is_empty(), "舊視窗照樣關了");
}
