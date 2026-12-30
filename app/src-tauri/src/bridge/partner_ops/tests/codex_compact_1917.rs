use super::codex_manage_1917::{case_on, opened, Case, NEW, T};
use super::*;
use crate::bridge::compact::{Ctx, Quota, Win};
use crate::launch::codex_open::succeed::Answer;

const REAL: &str = include_str!("../../../../tests/fixtures/codex-rollouts/compact-0.180.0.jsonl");
const OPENED: u64 = 1_798_353_600_000;

fn stamp(ms: u64) -> String {
    crate::quota_core::iso_secs(ms as i64)
}

fn compacted(ms: u64) -> String {
    json!({ "timestamp": stamp(ms), "type": "compacted", "payload": { "message": "整理", "replacement_history": [] } }).to_string() + "\n"
}

fn count(ms: u64, used: u64, five_used: f64) -> String {
    json!({ "timestamp": stamp(ms), "type": "event_msg", "payload": { "type": "token_count", "info": { "last_token_usage": { "total_tokens": used }, "model_context_window": 200_000 }, "rate_limits": { "limit_id": "codex", "primary": { "used_percent": five_used, "window_minutes": 300, "resets_at": 1_798_357_657 }, "secondary": { "used_percent": 40.0, "window_minutes": 10080, "resets_at": 1_798_857_657 } } } }).to_string() + "\n"
}

fn talking(lines: &str) -> Case {
    let c = opened();
    c.set_look("idle");
    let rollout = c.r.tmp.path().join("rollout-x.jsonl");
    std::fs::write(&rollout, lines).unwrap();
    if let Some(Ok(Some(look))) = c.desk.look.lock().unwrap().as_mut() {
        look.rollout = Some(rollout.clone());
    }
    *c.desk.rollout.lock().unwrap() = Some(rollout);
    c.desk.opened_at.store(OPENED, Ordering::SeqCst);
    c.desk.now.store(OPENED + 600_000, Ordering::SeqCst);
    c
}

fn win(c: &Case) -> Win {
    c.ops.compact_scan().into_iter().find(|w| w.sid == T).unwrap()
}

fn not_this(_now: i64) -> (Quota, Option<String>) {
    panic!("Codex 夥伴不看 Claude 的額度")
}

#[test]
fn _1917_codex_自動交接_真的壓縮記錄數得到_用量是壓縮後的新值() {
    let c = talking(REAL);
    let w = win(&c);
    assert_eq!((w.name.as_str(), w.count, w.last_compact_ms), ("小寇", 1, 1_798_353_723_538));
    let ctx = w.context.unwrap();
    assert!(ctx.pct < 10 && ctx.at > w.last_compact_ms, "{ctx:?}");
    assert_eq!(w.own_quota, Some(Quota::Unknown), "這段紀錄沒有額度，不能當成夠用");

    let c2 = talking(REAL);
    c2.desk.opened_at.store(1_798_353_800_000, Ordering::SeqCst);
    assert_eq!(win(&c2).count, 0, "這次開視窗之前的壓縮不算");
}

#[test]
fn _1917_codex_自動交接_額度讀它自己那段對話的_太舊就當讀不到() {
    let c = talking(&(compacted(OPENED + 60_000) + &count(OPENED + 120_000, 170_000, 12.0)));
    let w = win(&c);
    assert_eq!((w.count, w.context, w.own_quota), (1, Some(Ctx { pct: 85, at: OPENED + 120_000 }), Some(Quota::Known { five: 88.0, week: 60.0 })));
    c.desk.now.store(OPENED + 40 * 60_000, Ordering::SeqCst);
    assert_eq!(win(&c).own_quota, Some(Quota::Unknown));
    c.desk.open.lock().unwrap().clear();
    assert!(c.ops.compact_scan().iter().all(|w| w.sid != T), "關掉的不巡");
}

#[tokio::test]
async fn _1917_codex_自動交接_快滿就照換班走一次_新對話還是同一位() {
    let c = talking(&(compacted(OPENED + 60_000) + &count(OPENED + 120_000, 170_000, 12.0)));
    *c.desk.answers.lock().unwrap() = vec![Answer::Done("做到第三步".into())];
    c.ops.compact_round(true, 2, 98, not_this).await;
    for _ in 0..500 {
        if c.desk.said.lock().unwrap().len() == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let asked = c.desk.asked.lock().unwrap().clone();
    assert!(asked.len() == 1 && asked[0].contains("系統通知該換手了") && asked[0].contains("85%"), "{asked:?}");
    assert_eq!(c.desk.said.lock().unwrap()[0].0, NEW);
    assert!(c.desk.started.lock().unwrap()[0].words.contains("做到第三步"));
    assert!(c.r.terminated().contains(&610));
}

#[tokio::test]
async fn _1917_codex_自動交接_額度不夠_不換班_告訴它先寫好交接_沒開開關就完全不管() {
    let c = talking(&(compacted(OPENED + 60_000) + &count(OPENED + 120_000, 170_000, 99.0)));
    c.ops.compact_round(true, 2, 98, not_this).await;
    let said = c.desk.said.lock().unwrap().clone();
    assert!(said.len() == 1 && said[0].0 == T && said[0].1.contains("這次不會自動換班：5 小時額度只剩 1%"), "{said:?}");
    assert!(!said[0].1.contains("，寫到 "), "Codex 寫不進那個資料夾，不叫它存檔");
    assert!(c.r.terminated().is_empty() && c.desk.asked.lock().unwrap().is_empty());
}

#[test]
fn _1917_codex_自動交接_寫交接時又壓縮了_這一輪作罷_視窗留著() {
    let c = talking("");
    let gone = Arc::new(AtomicBool::new(true));
    let mut op = mk_op("handover", json!({ "name": "小寇", "partner_id": c.who.to_string() }));
    op.abandon = Some(gone);
    let r = c.ops.execute(&op);
    assert_eq!(r.status, "abandoned", "{}", r.detail);
    assert!(c.r.terminated().is_empty());
    assert_eq!(*c.desk.held.lock().unwrap(), [true, false], "信要放開");
}

#[test]
fn _1917_codex_自動交接_巡的時候只看紀錄檔_不去問對話服務() {
    let c = talking(&(compacted(OPENED + 60_000) + &count(OPENED + 120_000, 170_000, 12.0)));
    *c.desk.look.lock().unwrap() = None;
    assert_eq!(win(&c).count, 1);
}

#[tokio::test]
async fn _1917_codex_自動交接_開關沒開_不巡也不對視窗說話() {
    let c = case_on(true, false);
    c.set_look("idle");
    let rollout = c.r.tmp.path().join("rollout-x.jsonl");
    std::fs::write(&rollout, compacted(OPENED + 60_000) + &count(OPENED + 120_000, 170_000, 99.0)).unwrap();
    if let Some(Ok(Some(look))) = c.desk.look.lock().unwrap().as_mut() {
        look.rollout = Some(rollout.clone());
    }
    *c.desk.rollout.lock().unwrap() = Some(rollout);
    c.desk.opened_at.store(OPENED, Ordering::SeqCst);
    c.desk.now.store(OPENED + 600_000, Ordering::SeqCst);
    assert!(c.ops.compact_scan().iter().all(|w| w.sid != T), "開關沒開不巡 Codex");
    c.ops.compact_round(true, 2, 98, not_this).await;
    assert!(c.desk.said.lock().unwrap().is_empty() && c.desk.asked.lock().unwrap().is_empty() && c.r.env.told.lock().unwrap().is_empty());
}
