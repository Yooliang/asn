//! 轉交原文替換預設開（#2945 ②）：預設開著、通過啟動自我測試才生效；沒過走退回重打（整封核對與短版保護照舊）；群組訊息也走原文替換。
use super::rooms_launch::{rmsg, room, set_rooms};
use super::*;
use crate::bridge::forward_gate;
use crate::bridge::forward_selftest::Outcome;

/// 旗標開著（預設就是開）、有 hook、沒有強制：要靠自我測試才生效
fn on(h: &mut H) {
    h.core.cfg.forward_exact = true;
    h.core.cfg.forward_exact_unverified = false;
    h.core.cfg.forward_hook = true;
}

fn fake(o: Outcome) -> impl Fn(&str, &std::path::Path) -> (Option<String>, Outcome) + Send + Sync + 'static {
    move |_: &str, _: &std::path::Path| (Some("9.9.9".to_string()), o.clone())
}

async fn selftest_round(h: &mut H, now: u64) {
    h.core.tick(now).await;
    for _ in 0..400 {
        if !h.core.test_selftest_busy() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        h.core.tick(now).await;
    }
}

fn hook(h: &H, to: &str, msg: &str) -> Option<Value> {
    let input = json!({"tool_name": "SendMessage", "tool_input": {"to": to, "message": msg, "summary": "s"}}).to_string();
    forward_gate::run_hook(h.work.path(), &input).0.map(|o| serde_json::from_str(&o).unwrap())
}

fn decision(v: &Option<Value>) -> &str {
    v.as_ref().and_then(|v| v["hookSpecificOutput"]["permissionDecision"].as_str()).unwrap_or("allow")
}

#[test]
fn 沒設環境變數_設定預設是開的_強制生效預設仍是關() {
    if std::env::var("ASN_FORWARD_EXACT").is_ok() || std::env::var("ASN_FORWARD_EXACT_UNVERIFIED").is_ok() {
        return; // 這台機器自己設了：讀到的不是預設
    }
    let c = crate::bridge::core::Config::from_env("T", std::env::temp_dir().join("asn-exact-default-unused"));
    assert!(c.forward_exact, "預設開");
    assert!(!c.forward_exact_unverified, "強制生效的語意不變：預設關");
    assert!(crate::bridge::worker::forward_exact_enabled());
}

#[tokio::test]
async fn 預設開但自我測試沒通過前不生效_通過才生效() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    on(&mut h);
    h.core.test_set_selftest(fake(Outcome::Passed("ok".into())));
    assert!(!h.core.test_exact_active(), "還沒測過：不生效");
    selftest_round(&mut h, T0).await;
    assert!(h.core.test_exact_active(), "通過：生效");
    h.fr.put(mail(1, json!({"body": "機密內文"})));
    h.core.pull("test", T0 + 10).await;
    let said = h.said();
    assert!(said[0].ends_with(&forward_gate::placeholder_line(&uid(1))) && !said[0].contains("機密內文"), "生效：worker 只拿到佔位行 {}", said[0]);
    assert!(h.work.path().join(forward_gate::BODY_DIR).join(uid(1)).exists());
}

#[tokio::test]
async fn 自我測試沒過或測不了_走退回重打_整封核對照舊() {
    for outcome in [Outcome::Failed("內容不同".into()), Outcome::Unrun("起不來".into())] {
        let mut h = harness(&[("T-乙", "idle")]).await;
        on(&mut h);
        h.core.test_set_selftest(fake(outcome.clone()));
        selftest_round(&mut h, T0).await;
        assert!(!h.core.test_exact_active(), "{outcome:?}");
        assert!(h.core.log.has("轉交走舊辦法"), "log 寫明走退回");
        h.fr.put(mail(1, json!({"body": "第二行內文\n第三行"})));
        h.core.pull("test", T0 + 10).await;
        assert!(h.said()[0].contains("<<<MAIL\n") && h.said()[0].contains("第二行內文"), "整封交給 worker：{}", h.said()[0]);
        assert!(!h.work.path().join(forward_gate::BODY_DIR).exists(), "不寫 forward-body：提示詞分流看 inflight 有沒有 body");
        assert!(forward_gate::read_inflight(h.work.path()).unwrap().get(&uid(1)).unwrap().body.is_none());
        let (to, full) = h.core.fwd_probe(&uid(1)).unwrap();
        assert!(h.work.path().join(forward_gate::FULL_DIR).join(uid(1)).exists(), "整封核對用的全文檔還在");
        assert_eq!(decision(&hook(&h, &to, &full)), "allow");
        let altered = full.replace("第三行", "第三衍");
        assert_eq!(decision(&hook(&h, &to, &altered)), "deny", "改過一個字：擋");
    }
}

#[tokio::test]
async fn 群組訊息也走原文替換_收件人與編號對_換上的是橋存的含路徑行的全文() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.core.cfg.forward_exact = true;
    h.core.cfg.forward_exact_unverified = true; // 強制生效（跳過自我測試）
    h.core.cfg.forward_hook = true;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-視窗甲": true}}))], json!([{"member": "T~T-視窗甲", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    let id = h.core.pending.iter().find(|p| p.room.is_some()).expect("群組訊息轉交中").id.clone();
    let (to, full) = h.core.fwd_probe(&id).unwrap();
    assert!(full.starts_with("[ASN_HEAD]\n群組：專案群\n") && full.contains("\n[ASN_BODY]\n群組內文-2\n[ASN_BODY_END]\n"), "{full}");
    assert!(full.contains("\n你與收發室的往來記錄在："), "原文含路徑行");
    assert_eq!(forward_gate::read_body(h.work.path(), &id).as_deref(), Some(full.as_str()), "內文檔＝橋存的全文");
    assert!(!h.work.path().join(forward_gate::FULL_DIR).join(&id).exists(), "群組不存退回路徑的全文檔");
    let placeholder = forward_gate::placeholder_line(&id);
    assert!(h.said().last().unwrap().ends_with(&placeholder) && !h.said().last().unwrap().contains("群組內文-2"), "worker 只拿到佔位行");
    // 收件人錯、編號錯：擋
    assert!(decision(&hook(&h, "T-別人", &placeholder)) == "deny");
    let other = forward_gate::placeholder_line(&uid(77));
    assert!(decision(&hook(&h, &to, &other)) == "deny");
    // 對的：換上橋存的全文
    let ok = hook(&h, &to, &placeholder);
    assert_eq!(decision(&ok), "allow");
    assert_eq!(ok.as_ref().unwrap()["hookSpecificOutput"]["updatedInput"]["message"], json!(full));
    // 工具成功＋已套用紀錄對上：算轉交完成
    for l in ok_send_lines("toolu_room", &to, &placeholder) {
        h.core.on_worker_line(l, T0 + 10).await;
    }
    h.core.on_worker_line(res(&format!("SENT {id}")), T0 + 10).await;
    assert!(h.core.log.has("forwarded room=R1 #2"), "{:?}", h.core.log.recent());
}
