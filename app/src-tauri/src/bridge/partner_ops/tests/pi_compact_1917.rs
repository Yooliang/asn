use super::fake_backend::ops_on;
use super::*;
use crate::bridge::compact::{Ctx, Quota, Win};
use crate::bridge::engines::pi;

const SID: &str = "0198f000-1111-7222-8333-444444444444";

fn talking(ext: u64, extra: Value) -> Rig {
    let r = rig(Opt::default());
    let dir = pi::windows_dir(&r.env.pi_home);
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": SID, "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": "idle", "at": NOW, "provider": "deepseek", "contextUsed": 85_000, "contextLimit": 100_000, "compactions": 1, "lastCompactAt": NOW - 60_000 });
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    std::fs::write(dir.join(format!("{SID}.json")), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(4001);
    rig_engine(&r, "pi", "小丙", Some(SID), Some(4001));
    r
}

fn win(r: &Rig) -> Option<Win> {
    r.ops.compact_scan().into_iter().find(|w| w.sid == SID)
}

fn not_this(_now: i64) -> (Quota, Option<String>) {
    panic!("pi 夥伴不看 Claude 的額度")
}

fn row(at: u64) -> Value {
    let read_at = crate::quota_core::iso_secs(at as i64);
    json!({ "vendor": "minimax", "windows": [{ "name": "five_hour", "left_pct": 70.0, "read_at": read_at }, { "name": "weekly", "left_pct": 40.0, "read_at": read_at }] })
}

#[test]
fn _1917_pi_自動交接_次數和用量照擴充送的_太舊的擴充不管() {
    let w = win(&talking(6, json!({}))).unwrap();
    assert_eq!((w.name.as_str(), w.count, w.context, w.last_compact_ms), ("小丙", 1, Some(Ctx { pct: 85, at: NOW }), NOW - 60_000));
    assert_eq!(win(&talking(6, json!({ "compactions": null, "lastCompactAt": null, "contextUsed": null }))).map(|w| (w.count, w.context)), Some((0, None)), "剛打開還沒算出用量");
    assert!(win(&talking(5, json!({}))).is_none(), "沒送次數的舊擴充，不能當成壓縮過 0 次");
}

#[test]
fn _1917_pi_自動交接_額度看它用哪一家_不知道的不猜() {
    let quota = |provider: &str, rows: Vec<Value>| {
        let r = talking(6, json!({ "provider": provider }));
        *r.env.minimax.lock().unwrap() = rows;
        win(&r).unwrap().own_quota.unwrap()
    };
    let known = Quota::Known { five: 70.0, week: 40.0 };
    assert_eq!((quota("minimax", vec![row(NOW)]), quota("minimax-cn", vec![row(NOW)])), (known.clone(), known));
    assert_eq!(quota("minimax", vec![row(NOW), row(NOW)]), Quota::Unknown, "有兩個帳號時分不出是哪一個");
    assert_eq!((quota("minimax", vec![]), quota("minimax", vec![row(NOW - 3 * 3_600_000)])), (Quota::Unknown, Quota::Unknown), "沒讀到、太舊都當讀不到");
    assert_eq!(quota("anthropic", vec![row(NOW)]), Quota::Unknown, "別家不能拿 MiniMax 的額度");
    assert_eq!((quota("deepseek", vec![]), quota("openrouter", vec![])), (Quota::PaidByUse { usable: true }, Quota::PaidByUse { usable: true }), "按量計費，沒有額度窗");
}

#[tokio::test]
async fn _1917_deepseek_自動交接_不看額度上限_讀到餘額用完才只提醒() {
    for (balance, goes) in [(None, true), (Some(true), true), (Some(false), false)] {
        let r = talking(6, json!({}));
        *r.env.deepseek.lock().unwrap() = balance;
        r.ops.compact_round(true, 2, 50, not_this).await;
        let said = if goes { "開始交接「小丙」" } else { "已告訴「小丙」這次不會自動換班" };
        for _ in 0..200 {
            if r.log.has(said) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert!(r.log.has(said), "{balance:?} {:?}", r.log.recent());
        assert_eq!(r.log.has("開始交接"), goes, "{balance:?}");
    }
    let told = super::super::handoff_ask::hold_notice_text(&crate::bridge::compact::Why::NoBalance, 3, None);
    assert!(told.contains("餘額用完，要先加值") && !told.contains("讀不到額度"), "{told}");
}

#[tokio::test]
async fn _1917_deepseek_餘額用完的提醒信說餘額用完_舊後台不認得就改寄讀不到額度() {
    for (old_backend, kind) in [(false, "remind_no_balance"), (true, "remind_unknown")] {
        let st = Arc::new(Mutex::new(Srv { refuse_no_balance: old_backend, ..Default::default() }));
        let mut r = talking(6, json!({}));
        r.ops = ops_on(&r, st.clone());
        rig_engine(&r, "pi", "小丙", Some(SID), Some(4001));
        *r.env.deepseek.lock().unwrap() = Some(false);
        r.ops.compact_round(true, 2, 50, not_this).await;
        for _ in 0..200 {
            if !st.lock().unwrap().mails.is_empty() { break; }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let mails = st.lock().unwrap().mails.clone();
        assert_eq!(mails.iter().map(|m| m["kind"].as_str().unwrap()).collect::<Vec<_>>(), [kind], "{:?}", r.log.recent());
        assert_eq!(mails[0].get("reason"), None);
    }
}

#[tokio::test]
async fn _1917_pi_自動交接_快滿就走換班_沒開就不動() {
    for on in [true, false] {
        let r = talking(6, json!({}));
        r.ops.compact_round(on, 2, 98, not_this).await;
        for _ in 0..200 {
            if r.log.has("開始交接「小丙」") { break; }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(r.log.has("開始交接「小丙」"), on, "{:?}", r.log.recent());
    }
}

#[tokio::test]
async fn _1917_pi_自動交接_剛壓縮完還沒算出用量_不當成快滿() {
    let r = talking(6, json!({ "compactions": 3, "contextUsed": null }));
    r.ops.compact_round(true, 2, 98, not_this).await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!r.log.has("開始交接"), "{:?}", r.log.recent());
}

#[test]
fn _1917_pi_自動交接_額度用完_沒登入_不是開在視窗裡的_都不動它() {
    for (why, extra) in [("額度用完", json!({ "error": "402 Insufficient Balance" })), ("沒登入", json!({ "error": "401 invalid api key" })), ("別的程式在用", json!({ "mode": "rpc" }))] {
        assert!(win(&talking(6, extra)).is_none(), "{why}");
    }
    assert!(win(&talking(6, json!({ "mode": "tui" }))).is_some());
}

#[test]
fn _1917_pi_子代理_照夥伴代號找到那段對話_程序不在就不看() {
    use crate::launch::subagents::SubagentsReq;
    let r = talking(6, json!({}));
    let directory = r.ops.directory.lock().unwrap().clone().unwrap();
    let who = directory.list().into_iter().find(|p| p.engine.0 == "pi").unwrap();
    let (who, began) = (who.id, who.process.unwrap().1);
    let talk = |alive: bool| SubagentsReq { partner_id: who.clone(), window: None, codex_talk: None, pi_talk: None }.addressed(Some(&directory), &|_| Some(began).filter(|_| alive)).pi_talk;
    assert_eq!((talk(true).as_deref(), talk(false)), (Some(SID), None));
}
