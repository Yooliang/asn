use super::*;
use crate::bridge::roster::PartnerAnswer;
use crate::bridge::usage_totals::{self, Book};
use crate::partner::id::PartnerId;
use crate::usage::FileTokens;

fn pid(code: &str) -> PartnerId {
    code.parse().unwrap()
}

fn merged(core: &mut Core, from: &PartnerId, now: u64) {
    core.test_apply_answer(PartnerAnswer { accepted: vec![pid(NEW)], replaced: vec![(from.clone(), pid(NEW))], refused: vec![] }, now);
}

fn spent(n: u64) -> FileTokens {
    FileTokens { output: n, ..Default::default() }
}

fn record(h: &H, id: &PartnerId) -> String {
    std::fs::read_to_string(h.core.cfg.handoff_dir.join(format!("{id}.md"))).unwrap_or_default()
}

fn order(text: &str) -> Vec<u32> {
    let mut at: Vec<(usize, u32)> = (1..=9).filter_map(|n| text.find(&format!("id={}", uid(n))).map(|i| (i, n))).collect();
    at.sort();
    at.into_iter().map(|(_, n)| n).collect()
}

fn who(h: &H) -> PartnerId {
    h.core.roster.iter().find(|w| w.name == "T-甲").and_then(|w| w.partner_id.clone()).unwrap()
}

#[tokio::test]
async fn 換編號後_往來記錄照樣接著寫_新舊兩份照時間併在一起() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let old = who(&h);
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    h.forward(mail(3, json!({"to_agent": "T-甲"})), T0 + 20_000).await;
    let text = record(&h, &old);
    let dir = h.core.cfg.handoff_dir.clone();
    std::fs::write(dir.join(format!("{NEW}.md")), text.replace(&old.to_string(), NEW).replace(&uid(1), &uid(2)).replace(&uid(3), &uid(4)).replace("T-甲", "T-舊名")).unwrap();
    merged(&mut h.core, &old, T0 + 30_000);
    let now = record(&h, &pid(NEW));
    assert_eq!(order(&now), [1, 2, 3, 4], "{now}");
    assert!(now.starts_with(&format!("# 夥伴 ID：{NEW}｜")), "{now}");
    assert!(!dir.join(format!("{old}.md")).exists());
    h.forward(mail(5, json!({"to_agent": "T-甲"})), T0 + 40_000).await;
    assert_eq!(order(&record(&h, &pid(NEW))), [1, 2, 3, 4, 5]);
}

#[tokio::test]
async fn 換編號後_新編號還沒有記錄的整份搬過去_本來就沒有的不留空檔() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let old = who(&h);
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    let before = record(&h, &old);
    merged(&mut h.core, &old, T0 + 1_000);
    assert_eq!(record(&h, &pid(NEW)), before.replace(&old.to_string(), NEW));
    let mut h = harness(&[("T-甲", "idle")]).await;
    let old = who(&h);
    merged(&mut h.core, &old, T0 + 1_000);
    assert!(!h.core.cfg.handoff_dir.join(format!("{NEW}.md")).exists());
}

#[tokio::test]
async fn 換編號後_用量合計照樣連前幾段對話一起算() {
    let data = tempfile::tempdir().unwrap();
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    let old = who(&h);
    let mut book = Book::default();
    for (id, sid, n) in [(&old, "sess-a", 100), (&old, "sess-b", 30), (&pid(NEW), "sess-b", 20), (&pid(PID_B), "sess-c", 7)] {
        book.put(id, sid, spent(n), spent(n / 10), T0);
    }
    usage_totals::save(data.path(), &book).unwrap();
    merged(&mut h.core, &old, T0 + 1_000);
    let of = |id: &PartnerId, sid: &str| usage_totals::load(data.path()).unwrap().view(id, sid, T0).map(|v| (v.total, v.here));
    for _ in 0..200 {
        if of(&old, "sess-b").is_none() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(of(&pid(NEW), "sess-b"), Some((143, 33)));
    assert_eq!((of(&old, "sess-a"), of(&pid(PID_B), "sess-c")), (None, Some((7, 7))));
}

#[tokio::test]
async fn 換編號後_回告知信照樣寄給那封信的寄件人_不寄給在等回覆的別人() {
    for reopen in [false, true] {
        let mut h = harness(&[("T-甲", "idle")]).await;
        let old = who(&h);
        h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
        h.forward(mail(5, json!({"to_agent": "T-甲", "from_agent": "W-會計", "expects_reply": false})), T0 + 1).await;
        merged(&mut h.core, &old, T0 + 2);
        if reopen {
            h.core.flush();
            h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 3);
            h.core.refresh_roster(T0 + 3).await;
        }
        h.core.on_worker_line(res(&reply_block("T-甲", &format!("[回覆 id={} → 對方]\n金額好像不對", uid(5)))), T0 + 4).await;
        let sent = h.fr.sent();
        assert_eq!(sent.iter().map(|s| s["to_agent"].as_str().unwrap()).collect::<Vec<_>>(), ["W-會計"], "{reopen}");
        assert!(!h.core.pending[0].replied);
    }
}
