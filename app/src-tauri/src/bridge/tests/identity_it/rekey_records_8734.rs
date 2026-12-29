use super::*;
use crate::bridge::roster::PartnerAnswer;
use crate::bridge::usage_totals::{self, Book};
use crate::partner::id::PartnerId;
use crate::usage::FileTokens;

const OLD: &str = "p_aaaabbbbccccddddeeee";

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
    assert!(now.lines().next().unwrap().ends_with("目前名字：T-甲"), "{now}");
    let left = record(&h, &old);
    assert!(order(&left).is_empty() && left.contains(&format!("{NEW}.md")), "{left}");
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

fn log_of(h: &H) -> crate::bridge::corrlog::CorrLog {
    crate::bridge::corrlog::CorrLog::new(h.core.cfg.handoff_dir.clone())
}

fn note(log: &crate::bridge::corrlog::CorrLog, id: &PartnerId, n: u32, at: u64) {
    use crate::bridge::corrlog::{Dir, Entry};
    let _ = log.append(id, "T-甲", &Entry { ts_ms: at, dir: Dir::Op, from: "手機", to: "T-甲", id: &uid(n), body: "動作", attachments: &[] });
}

#[tokio::test]
async fn 換編號後_拿著舊編號的遠端操作_照樣寫進新編號那份() {
    let h = harness(&[("T-甲", "idle")]).await;
    let (core, ops, old, new, last) = (log_of(&h), log_of(&h), pid(OLD), pid(NEW), pid(PID_B));
    note(&core, &old, 1, T0);
    core.rekey(&old, &old, T0 + 1_000).unwrap();
    assert_eq!(order(&record(&h, &old)), [1]);
    core.rekey(&old, &new, T0 + 1_000).unwrap();
    note(&ops, &old, 2, T0 + 2_000);
    core.rekey(&new, &last, T0 + 3_000).unwrap();
    note(&ops, &old, 3, T0 + 4_000);
    assert_eq!([&old, &new, &last].map(|id| order(&record(&h, id))), [vec![], vec![], vec![1, 2, 3]]);
    core.rekey(&last, &old, T0 + 5_000).unwrap();
    note(&ops, &new, 4, T0 + 6_000);
    assert_eq!(order(&record(&h, &old)), [1, 2, 3, 4]);
    assert!(!record(&h, &old).contains("搬到"));
}

#[tokio::test]
async fn 換編號當下搬不動往來記錄_下一筆寫入時補搬_不弄丟() {
    let h = harness(&[("T-甲", "idle")]).await;
    let (log, old, new) = (log_of(&h), pid(OLD), pid(NEW));
    note(&log, &old, 1, T0);
    let blocked = h.core.cfg.handoff_dir.join(format!("{NEW}.md"));
    std::fs::create_dir_all(blocked.join("擋")).unwrap();
    assert!(log.rekey(&old, &new, T0 + 1_000).is_err());
    assert_eq!(order(&record(&h, &old)), [1]);
    std::fs::remove_dir_all(&blocked).unwrap();
    note(&log, &new, 2, T0 + 2_000);
    assert_eq!(order(&record(&h, &new)), [1, 2]);
}

#[test]
fn 換編號當下搬不動用量_下一次讀寫時照先後補搬() {
    let data = tempfile::tempdir().unwrap();
    let (a, b, c) = (pid(OLD), pid(NEW), pid(PID_B));
    let file = data.path().join(usage_totals::FILE_NAME);
    std::fs::create_dir_all(&file).unwrap();
    usage_totals::owe_rekey(data.path(), &[(a.clone(), b.clone())]);
    usage_totals::owe_rekey(data.path(), &[(b.clone(), c.clone())]);
    assert!(usage_totals::settle_rekey(data.path()).is_err());
    std::fs::remove_dir_all(&file).unwrap();
    let mut book = Book::default();
    book.put(&a, "sess-a", spent(100), spent(0), T0);
    usage_totals::save(data.path(), &book).unwrap();
    usage_totals::refresh_all(data.path(), &[], &Default::default(), &[(c.clone(), "sess-b".to_string(), None)], T0);
    let total = |id: &PartnerId| usage_totals::load(data.path()).unwrap().view(id, "sess-a", T0).map(|v| v.total);
    assert_eq!([total(&a), total(&b), total(&c)], [None, None, Some(100)]);
}
