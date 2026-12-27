use super::*;
use crate::bridge::compact::{Ctx, Quota, Win};
use crate::bridge::engines::pi;

const SID: &str = "psid";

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
    assert_eq!(win(&talking(6, json!({ "compactions": null, "contextUsed": null }))).map(|w| (w.count, w.context)), Some((0, None)), "剛壓縮完它還沒算出用量");
    assert!(win(&talking(5, json!({}))).is_none(), "沒送次數的舊擴充，不能當成壓縮過 0 次");
}

#[test]
fn _1917_pi_自動交接_額度看它用哪一家_不知道的不猜() {
    let quota = |provider: &str, rows: Vec<Value>| {
        let r = talking(6, json!({ "provider": provider }));
        *r.env.minimax.lock().unwrap() = rows;
        win(&r).unwrap().quota.unwrap()
    };
    let known = Quota::Known { five: 70.0, week: 40.0 };
    assert_eq!((quota("minimax", vec![row(NOW)]), quota("minimax-cn", vec![row(NOW)])), (known.clone(), known));
    assert_eq!(quota("minimax", vec![row(NOW), row(NOW)]), Quota::Unknown, "有兩個帳號時分不出是哪一個");
    assert_eq!((quota("minimax", vec![]), quota("minimax", vec![row(NOW - 3 * 3_600_000)])), (Quota::Unknown, Quota::Unknown), "沒讀到、太舊都當讀不到");
    assert_eq!(quota("anthropic", vec![row(NOW)]), Quota::Unknown, "別家不能拿 MiniMax 的額度");
    assert_eq!(quota("deepseek", vec![]), Quota::Known { five: 100.0, week: 100.0 }, "按量計費，沒有額度窗");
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
