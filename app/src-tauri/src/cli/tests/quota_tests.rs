use super::*;
use crate::cli::quota::{account_of, report, rows, state_at};
use crate::ledger_accounts::{Accounts, Desk};

fn vector(raw: &str) -> Value {
    serde_json::from_str(raw).expect("vector")
}

fn ledger() -> Value {
    vector(include_str!("../../../../../shared/test-vectors/quota-ledger.json"))
}

fn keep(f: &Fx, quota: &Value, partners: &Value, read_at: i64) {
    let desk = Desk::default();
    desk.remember(Box::new(|| true), &json!({"now": "r1", "accounts": [{"vendor": "claude", "account": "a@x.tw", "windows": [], "nodes": []}]}), read_at);
    assert_eq!(desk.save(&Accounts::at(&f.env.relay_home), &json!("r1"), quota, partners, read_at), json!({"ok": true}));
}

fn book(quota: Value, partners: Value, read_at: i64) -> Value {
    json!({"ok": true, "read_at_ms": read_at, "quota": quota, "partners": partners})
}

fn one(windows: Value, states: Value) -> Value {
    json!({"claude|a@x.tw": {"vendor": "claude", "vendor_label": "Claude", "account": "a@x.tw", "plan": "Max 5x", "lapsed": false, "windows": windows, "states": states}})
}

#[test]
fn 用完與太舊_跟帳號頁同一份共用案例逐筆相同() {
    let (kept, cases) = (ledger(), vector(include_str!("../../../../../shared/test-vectors/quota-state.json")));
    let now = kept["now_ms"].as_i64().unwrap();
    let list = cases["cases"].as_array().unwrap();
    assert!(list.len() >= 25);
    for c in list {
        let name = c["name"].as_str().unwrap();
        let row = &rows(&book(kept["quota"][name].clone(), json!({}), now), "", now)[0];
        assert_eq!((&row["state"], &row["window"]), (&c["state"], &c["window"]), "{name}");
        if let Some(out) = c["window"].as_str() {
            let shown = row["windows"].as_array().unwrap().iter().find(|w| w["slot"] == out).expect(name);
            assert_eq!(shown["resets_at"].as_str().unwrap().replace(".000Z", "Z"), c["resets_at"].as_str().unwrap(), "{name}");
        }
    }
}

#[test]
fn 夥伴用哪個帳號_跟帳號頁抽屜同一份共用案例逐筆相同() {
    let (kept, cases) = (ledger(), vector(include_str!("../../../../../shared/test-vectors/partner-account.json")));
    let list = cases["cases"].as_array().unwrap();
    assert!(list.len() >= 20);
    for c in list {
        let name = c["name"].as_str().unwrap();
        let book = book(kept["partners"][name]["quota"].clone(), kept["partners"][name]["partners"].clone(), 0);
        for (partner, want) in c["expect"].as_object().unwrap() {
            assert_eq!(json!(account_of(&book, partner)), *want, "{name}：{partner}");
        }
    }
}

#[test]
fn 狀態會自己隨時間走_重置過了不再說用完_時鐘太早就用第一段() {
    let states = json!({"states": [{"from_ms": 0, "state": "exhausted"}, {"from_ms": 100, "state": "stale"}, {"from_ms": 200, "state": "unknown"}]});
    for (now, want) in [(-5, "exhausted"), (0, "exhausted"), (99, "exhausted"), (100, "stale"), (199, "stale"), (200, "unknown"), (i64::MAX, "unknown")] {
        assert_eq!(state_at(&states, now)["state"], want, "{now}");
    }
    assert_eq!(*state_at(&json!({}), 5), Value::Null);
}

#[test]
fn 印出來的字_用完_還有_太舊_重置過_讀不到_失效各講各的() {
    const NOW: i64 = 1_798_070_400_000;
    const MIN: i64 = 60_000;
    let window = |left: i64| json!([{"slot": "weekly", "label": "每週", "left_pct": left, "resets_at_ms": NOW + 60 * MIN, "read_at_ms": NOW - 5 * MIN, "read_on": "工作機"}]);
    let first = |quota: Value| report(&book(quota, json!({}), NOW), "", NOW)[1].clone();
    let state = |state: &str, window: Value, over: Value| json!([{"from_ms": 0, "state": state, "window": window, "over": over}]);
    assert_eq!(
        report(&book(one(window(0), state("exhausted", json!("weekly"), json!([]))), json!({"claude|a@x.tw": [{"id": "W/p1", "name": "皮皮", "device": "工作機"}, {"id": "H/p2", "name": "雪", "device": ""}]}), NOW), "", NOW),
        vec![
            "這台在 2026/12/24 08:00:00 讀到的帳號列表（時間都是台北時間）",
            "Claude a@x.tw（Max 5x）：每週額度用完，2026/12/24 09:00:00 重置",
            "  每週剩 0%，2026/12/24 09:00:00 重置（2026/12/24 07:55:00 讀的，工作機）",
            "  正在用的夥伴：皮皮（工作機）、雪",
        ]
    );
    assert_eq!(first(one(window(40), state("ok", Value::Null, json!([])))), "Claude a@x.tw（Max 5x）：還有額度");
    assert_eq!(first(one(window(40), state("stale", Value::Null, json!([])))), "Claude a@x.tw（Max 5x）：這是很久以前讀的，可能已經變了");
    assert_eq!(first(one(window(0), state("stale", json!("weekly"), json!([])))), "Claude a@x.tw（Max 5x）：上次讀到每週額度用完，但那是很久以前讀的，可能已經變了");
    assert_eq!(first(one(window(40), state("unknown", Value::Null, json!(["weekly"])))), "Claude a@x.tw（Max 5x）：已重置，待更新");
    assert_eq!(first(one(json!([]), state("unknown", Value::Null, json!([])))), "Claude a@x.tw（Max 5x）：額度讀不到");
    let mut lapsed = one(window(40), state("ok", Value::Null, json!([])));
    lapsed["claude|a@x.tw"]["lapsed"] = json!(true);
    assert_eq!(first(lapsed), "Claude a@x.tw（Max 5x）：訂閱已失效；還有額度");
    let over = report(&book(one(window(40), state("unknown", Value::Null, json!(["weekly"]))), json!({}), NOW), "", NOW);
    assert_eq!(over[2..], ["  每週已重置，待更新", "  目前沒有夥伴在用"]);
}

#[test]
fn 這台很久沒重讀_第一行就講怎麼更新() {
    let old = |minutes: i64| report(&book(json!({}), json!({}), 0), "", minutes * 60_000);
    assert_eq!(old(30), vec!["這台在 1970/1/1 08:00:00 讀到的帳號列表（時間都是台北時間）", "還沒有帳號"]);
    assert!(old(31)[0].ends_with("。要最新的，在這台打開 ASN 的「設定」帳號頁"), "{}", old(31)[0]);
}

#[test]
fn quota_指令_讀這台的那一份_不連後台_沒有帳號列表講白話_參數錯誤() {
    assert!(crate::cli::is_subcommand(&["quota".to_string()]), "執行檔要認得這個指令，不能去開視窗");
    let b = Fake::start(|_: &Req, _| Resp::json(500, json!({"error": "internal"})));
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (code, out, err) = go(&f.env, &["quota"], "");
    assert_eq!((code, out.as_str()), (4, ""));
    assert!(err.starts_with("這台沒有帳號列表，查不到額度。") && err.contains("登入帳號"), "{err}");
    let read_at = crate::heartbeat::now_ms() as i64;
    let states = json!([{"from_ms": 0, "state": "ok", "window": null, "over": []}]);
    let windows = json!([{"slot": "weekly", "label": "每週", "left_pct": 40, "resets_at_ms": null, "read_at_ms": read_at, "read_on": ""}]);
    keep(&f, &one(windows, states), &json!({"claude|a@x.tw": [{"id": "W/p1", "name": "皮皮", "device": "工作機"}]}), read_at);
    let (code, out, _) = go(&f.env, &["quota"], "");
    assert!(code == 0 && out.contains("Claude a@x.tw（Max 5x）：還有額度") && out.contains("正在用的夥伴：皮皮（工作機）"), "{out}");
    for (word, hit) in [("皮", true), ("工作", true), ("CLAUDE", true), ("a@X", true), ("沒有這個", false)] {
        let (_, out, _) = go(&f.env, &["quota", word], "");
        assert_eq!((out.contains("a@x.tw"), out.contains("沒有符合的帳號")), (hit, !hit), "{word}");
    }
    let (code, out, _) = go(&f.env, &["quota", "--json"], "");
    let v: Value = serde_json::from_str(&out).unwrap();
    let row = &v["accounts"][0];
    assert_eq!((code, &row["state"], &row["windows"][0]["left_pct"], &row["windows"][0]["resets_at"], &row["partners"][0]["id"]), (0, &json!("ok"), &json!(40), &Value::Null, &json!("W/p1")));
    assert_eq!(go(&f.env, &["quota", "--x"], "").0, 1);
    assert_eq!(go(&f.env, &["quota", "a", "b"], "").0, 1);
    assert_eq!(b.count(), 0, "只讀本機檔");
    std::fs::write(f.env.relay_home.join("ledger").join("accounts.json"), "{").unwrap();
    let (code, _, err) = go(&f.env, &["quota"], "");
    assert!(code == 4 && err.starts_with("這台的帳號列表讀不出來"), "{err}");
}

#[test]
fn who_多一欄用哪個帳號_照夥伴代號對_不照名字_這台沒有列表就跟以前一樣() {
    let (pid, same_name) = ("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222");
    let b = Fake::start(move |_: &Req, _| Resp::ok(json!({"members": [
        {"id": "W", "name": "工作機", "agents": [{"name": "皮皮", "partner_id": pid}, {"name": "沒代號的"}]},
        {"id": "H", "name": "家用機", "agents": [{"name": "皮皮", "partner_id": same_name}]},
    ]})));
    let f = fx(&b.url(), Some("T-視窗甲"));
    let plain = format!("H/皮皮\t在線\t家用機\t{same_name}\nW/沒代號的\t在線\t工作機\nW/皮皮\t在線\t工作機\t{pid}\n");
    assert_eq!(go(&f.env, &["who"], "").1, plain);
    keep(&f, &one(json!([]), json!([])), &json!({"claude|a@x.tw": [{"id": format!("W/{pid}"), "name": "皮皮", "device": "工作機"}]}), 0);
    assert_eq!(go(&f.env, &["who"], "").1, plain.replace("W/皮皮\t在線\t工作機", "W/皮皮\t在線\t工作機\ta@x.tw"));
    let v: Value = serde_json::from_str(&go(&f.env, &["who", "--json"], "").1).unwrap();
    assert_eq!(v.as_array().unwrap().iter().map(|r| r["account"].clone()).collect::<Vec<_>>(), vec![Value::Null, Value::Null, json!("a@x.tw")]);
}
