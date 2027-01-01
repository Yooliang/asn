use super::*;
use crate::bridge::partner_ops::{OpsEnv, PartnerOps, SystemOpsEnv};

fn ask(h: &H, to: &str, text: &str) {
    SystemOpsEnv { data_dir: h.work.path().into(), relay: h.core.relay.clone(), local_mail: h.core.local_mail() }.tell(to, text).unwrap();
}

#[tokio::test]
async fn _9413_請夥伴寫交接_直接在本機交_不經過後台_只交一次() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    let asked = h.fr.st.lock().unwrap().inbox_queries.len();
    ask(&h, "T-乙", "請把交接寫到 X");
    for _ in 0..2 {
        h.core.hand_local_mail(T0 + 1).await;
    }
    let said = h.said();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].contains("信任等級：member") && !said[0].contains("擁有者身分"), "程式自己寫的，不能冒充本人：{}", said[0]);
    assert!(said[0].contains("請把交接寫到 X") && said[0].contains("T-ASN") && !said[0].contains("【要回信】"), "{}", said[0]);
    assert!(h.fr.sent().is_empty() && h.fr.st.lock().unwrap().inbox_queries.len() == asked);
    let id = h.core.local_mail().letters()[0]["id"].as_str().unwrap().to_string();
    worker_ok(&mut h.core, &id, T0 + 2).await;
    assert!(h.core.local_mail().letters().is_empty(), "交到了就拿掉");
    h.core.tick(T0 + 60_000).await;
    assert_eq!(h.said().len(), 1);
}

#[tokio::test]
async fn _9413_正在忙_等它做完就交_不用等人叫() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    ask(&h, "T-乙", "請把交接寫到 X");
    h.core.hand_local_mail(T0 + 1).await;
    assert_eq!(h.said().len(), 1, "一次只交一封");
    worker_ok(&mut h.core, &uid(1), T0 + 2).await;
    h.core.on_worker_line(res("SENT"), T0 + 3).await;
    assert!(h.core.retry_due(T0 + 3), "做完要馬上再拉一次");
    h.core.pull("retry", T0 + 4).await;
    assert!(h.said().last().unwrap().contains("請把交接寫到 X"), "{:?}", h.said());
}

#[tokio::test]
async fn _9413_額度用完先等著_恢復後只交一次() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let now = T0 + 400 * 86_400_000;
    ask(&h, "T-乙", "請把交接寫到 X");
    h.core.hand_local_mail(now).await;
    h.core.on_worker_line(quota_it::quota_line(now / 1000 + 3 * 3600), now + 1000).await;
    assert_eq!(h.core.pending[0].state, State::Held);
    h.core.tick(now + 60_000).await;
    assert_eq!(h.said().len(), 1, "額度還沒恢復");
    for later in [0, 31_000] {
        h.core.tick(now + 4 * 3_600_000 + later).await;
    }
    assert_eq!(h.said().len(), 2, "{:?}", h.said());
}

#[tokio::test]
async fn _9413_一直交不出去_過一天就丟掉_寫進紀錄() {
    let mut h = harness(&[]).await;
    h.core.cfg.one_per_turn = true;
    h.core.local_mail().put("N", "T-ASN", "T-乙", "請把交接寫到 X", T0);
    h.core.tick(T0 + 86_400_000).await;
    assert_eq!(h.core.log.count("not handed over for a day"), 0);
    h.core.local_mail().put("N", "T-ASN", "T-乙", "請把交接寫到 X", T0);
    h.core.tick(T0 + 86_400_001).await;
    assert_eq!(h.core.log.count("not handed over for a day"), 1);
    assert!(h.core.local_mail().letters().is_empty());
}

#[tokio::test]
async fn _9413_自己在收信的視窗_橋交不進去_照舊寄到它的信箱_寄不出去就留著再寄() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    self_pull_it::register(&h, "agy");
    self_pull_it::agy_alive(&mut h);
    h.core.refresh_roster(T0).await;
    crate::heartbeat::write_heartbeat(h.work.path(), "T-乙", 4242, T0).unwrap();
    for to in ["agy", "T-乙"] {
        ask(&h, to, "請把交接寫到 X");
        h.fr.st.lock().unwrap().send_fail_n = 1;
        h.core.hand_local_mail(T0 + 1).await;
        assert_eq!((h.fr.sent().len(), h.core.local_mail().letters().len()), (0, 1), "{to}：沒寄出去就還在");
        h.core.pull("test", T0 + 2).await;
        h.core.tick(T0 + 20_000).await;
        assert!(h.fr.sent().is_empty(), "{to}：剛失敗，先等一下");
        h.core.tick(T0 + 40_000).await;
        let sent = std::mem::take(&mut h.fr.st.lock().unwrap().sent);
        assert_eq!(sent.len(), 1, "{to}：{sent:?}");
        assert_eq!((&sent[0]["to_agent"], &sent[0]["body"], &sent[0]["expects_reply"]), (&json!(to), &json!("請把交接寫到 X"), &json!(false)));
        assert!(h.said().is_empty() && h.core.local_mail().letters().is_empty(), "{to}");
    }
}

#[tokio::test]
async fn _9413_剛接進來名單還沒重讀的視窗_也寄到它的信箱_不先說已經放進去() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    self_pull_it::register(&h, "agy");
    self_pull_it::agy_alive(&mut h);
    ask(&h, "agy", "請把交接寫到 X");
    h.core.hand_local_mail(T0 + 1).await;
    let sent = h.fr.sent();
    assert!(sent.len() == 1 && sent[0]["body"] == "請把交接寫到 X", "{sent:?}");
}

#[tokio::test]
async fn _9413_寄到它的信箱被後台拒絕_不再一直寄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    crate::heartbeat::write_heartbeat(h.work.path(), "T-乙", 4242, T0).unwrap();
    ask(&h, "T-乙", "請把交接寫到 X");
    {
        let mut st = h.fr.st.lock().unwrap();
        (st.send_fail_n, st.send_fail_code) = (1, 400);
    }
    h.core.hand_local_mail(T0 + 1).await;
    assert!(h.core.local_mail().letters().is_empty() && h.core.log.has("refused by the backend: dropped"));
}

#[tokio::test]
async fn _9413_夥伴操作和收信的橋用同一份() {
    let mut h = harness(&[]).await;
    let d = h.work.path().to_path_buf();
    let ops = PartnerOps::system(h.core.relay.clone(), h.core.log.clone(), d.clone(), d.clone(), d.join("sessions"), d.join("status"), &d, "T-收發室".into(), Arc::new(|| 0));
    let theirs = ops.local_mail.lock().unwrap().clone();
    h.core.set_partner_ops(ops);
    assert!(Arc::ptr_eq(&theirs, &h.core.local_mail()));
}

#[tokio::test]
async fn _9413_提醒卡住的夥伴_在本機交_用收發室的名字() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.stuck_prompt_enqueue(T0, crate::launch::stuck_prompt::StuckPrompt { name: "T-乙".into(), excerpt: "Do you want to proceed?".into(), partner: None, switch_model: false, screen_code: None });
    h.core.stuck_prompt_send(T0).await;
    h.core.hand_local_mail(T0 + 1).await;
    let said = h.said();
    assert!(said.len() == 1 && said[0].contains("T-收發室") && h.fr.sent().is_empty(), "{said:?}");
}

#[tokio::test]
async fn _9413_一交代就叫醒橋_不用等下一次巡檢() {
    let H { mut core, sink, fr, work, sessions: _sessions } = harness(&[("T-乙", "idle")]).await;
    (core.cfg.poll_ms, core.cfg.roster_ms, core.cfg.tick_ms) = (3_600_000, 3_600_000, 3_600_000);
    let log = core.log.clone();
    let env = SystemOpsEnv { data_dir: work.path().into(), relay: core.relay.clone(), local_mail: core.local_mail() };
    let ((_lines, lrx), (_events, erx)) = (tokio::sync::mpsc::unbounded_channel(), tokio::sync::mpsc::unbounded_channel());
    let task = tokio::spawn(super::super::run_loop(core, lrx, None, erx, Arc::default(), Arc::default(), Arc::default(), Arc::default()));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    env.tell("T-乙", "請把交接寫到 X").unwrap();
    for _ in 0..100 {
        if !sink.said.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    task.abort();
    let said = sink.said.lock().unwrap().clone();
    assert!(said.len() == 1 && said[0].contains("請把交接寫到 X") && fr.sent().is_empty(), "{said:?} {:?}", log.recent());
}

#[tokio::test]
async fn _9413_交到一半才開始自己收信_不再寄一份到信箱() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    ask(&h, "T-乙", "請把交接寫到 X");
    h.core.hand_local_mail(T0).await;
    crate::heartbeat::write_heartbeat(h.work.path(), "T-乙", 4242, T0 + 1).unwrap();
    h.core.tick(T0 + 40_000).await;
    assert!(h.said().len() == 1 && h.fr.sent().is_empty(), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _9413_額度用完等超過一天_恢復後只交一次_不記成丟掉_也不寄到信箱() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let now = T0 + 400 * 86_400_000;
    h.core.local_mail().put("N", "T-ASN", "T-乙", "請把交接寫到 X", now);
    h.core.hand_local_mail(now).await;
    h.core.on_worker_line(quota_it::quota_line(now / 1000 + 50 * 3600), now + 1000).await;
    crate::heartbeat::write_heartbeat(h.work.path(), "T-乙", 4242, now + 60_000).unwrap();
    h.core.tick(now + 61_000).await;
    assert_eq!(h.said().len(), 1);
    h.core.tick(now + 25 * 3_600_000).await;
    assert_eq!((h.said().len(), h.core.log.count("not handed over for a day")), (2, 0), "試送就是交這一封：{:?}", h.said());
    let id = h.core.local_mail().letters()[0]["id"].as_str().unwrap().to_string();
    worker_ok(&mut h.core, &id, now + 25 * 3_600_000 + 1).await;
    h.core.tick(now + 51 * 3_600_000).await;
    assert_eq!(h.said().len(), 2);
    assert!(h.core.local_mail().letters().is_empty() && !h.fr.sent().iter().any(|b| b["body"] == "請把交接寫到 X"), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _9413_寄到信箱一直失敗_越隔越久_紀錄只寫一次_之後不改在本機交() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    crate::heartbeat::write_heartbeat(h.work.path(), "T-乙", 4242, T0).unwrap();
    ask(&h, "T-乙", "請把交接寫到 X");
    h.fr.st.lock().unwrap().send_fail_n = 9;
    let mut left = vec![];
    for at in [0, 40_000, 75_000, 105_000, 200_000] {
        h.core.tick(T0 + at).await;
        left.push(9 - h.fr.st.lock().unwrap().send_fail_n);
    }
    assert_eq!(left, [1, 2, 2, 3, 3]);
    assert_eq!(h.core.log.count("not in the window's own box yet"), 1);
    assert!(h.said().is_empty(), "可能已經寄到了，不能再交一份：{:?}", h.said());
}

#[tokio::test]
async fn _9413_電腦時鐘往回調_不用等時鐘追上就再寄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let late = T0 + 36_000_000;
    crate::heartbeat::write_heartbeat(h.work.path(), "T-乙", 4242, late).unwrap();
    h.core.local_mail().put("N", "T-ASN", "T-乙", "請把交接寫到 X", late);
    h.fr.st.lock().unwrap().send_fail_n = 1;
    h.core.tick(late).await;
    h.core.clock_back(36_000_000, T0 + 60_000);
    assert!(h.core.local_mail().letters()[0]["at"].as_u64().unwrap() <= T0 + 60_000);
    h.core.tick(T0 + 61_000).await;
    assert!(h.fr.sent().len() == 1 && h.core.local_mail().letters().is_empty());
}

#[tokio::test]
async fn _9413_交不出去時_三十秒才再試一次() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.tick(T0 + 60_000).await;
    let tried = h.core.local_mail();
    assert!(!tried.again(T0 + 89_999));
    assert!(tried.again(T0 + 90_000));
}
