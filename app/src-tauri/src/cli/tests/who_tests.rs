//! asn who：名單 → 完整收件位址（#320）
use super::*;
use crate::cli::who::{quota_text, who_line, who_rows};

fn members() -> Value {
    json!([
        {"id": "W", "name": "公司機", "agents": [{"name": "W-政策"}], "offline_agents": []},
        {"id": "T", "name": "家用機", "agents": [{"name": "Test-Gemini"}, {"name": "藏起來", "hidden": true}, {"name": "看板", "receivable": false}],
         "offline_agents": [{"name": "舊視窗"}]},
        {"id": "G", "agents": [{"name": "grok"}]}
    ])
}

#[test]
fn 名單轉位址_本機排最前_背景運行照列並標出_離線與只顯示有標_片段過濾() {
    // 背景運行（hidden）以前整列跳過，收得到信的夥伴反而查不到位址；現在照列、標「背景運行」，跟電腦版名單一致
    let rows = who_rows(&members(), "T", "");
    let lines: Vec<String> = rows.iter().map(who_line).collect();
    assert_eq!(lines, vec![
        "T/Test-Gemini\t在線\t家用機（本機）",
        "T/看板\t在線、只顯示\t家用機（本機）",
        "T/舊視窗\t離線\t家用機（本機）",
        "T/藏起來\t在線、背景運行\t家用機（本機）",
        "G/grok\t在線\tG",
        "W/W-政策\t在線\t公司機",
    ]);
    assert_eq!(who_rows(&members(), "T", "gemini").len(), 1, "不分大小寫");
    assert_eq!(who_rows(&members(), "T", "公司").iter().map(|r| r.address.as_str()).collect::<Vec<_>>(), vec!["W/W-政策"], "也能用電腦名稱找");
    assert!(who_rows(&json!({"x": 1}), "T", "").is_empty(), "壞資料不丟錯");
}

#[test]
fn who_指令_印位址_json_與參數錯誤() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({"members": members()})),
        _ => Resp::json(404, json!({"error": "not_found"})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, out, err) = go(&f.env, &["who"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.starts_with("T/Test-Gemini\t在線\t家用機（本機）"), "{out}");
    let (c, out, _) = go(&f.env, &["who", "政策", "--json"], "");
    assert_eq!(c, 0);
    let v: Value = serde_json::from_str(out.trim()).unwrap();
    assert_eq!(v, json!([{"address": "W/W-政策", "node": "W", "name": "W-政策", "online": true, "device": "公司機", "receivable": true, "background": false, "here": false, "account": null}]));
    let (c, out, _) = go(&f.env, &["who", "藏起來"], "");
    assert_eq!((c, out.trim()), (0, "T/藏起來\t在線、背景運行\t家用機（本機）"), "背景運行的也查得到位址");
    let (c, out, _) = go(&f.env, &["who", "沒有這個"], "");
    assert_eq!((c, out.trim()), (0, "沒有符合的夥伴"));
    assert_eq!(go(&f.env, &["who", "--x"], "").0, 1);
    assert_eq!(go(&f.env, &["who", "a", "b"], "").0, 1);
    assert_eq!(b.of("list").len(), 4);
    // 後端錯誤：結束碼 4
    let e = Fake::start(|_: &Req, _| Resp::json(500, json!({"error": "internal"})));
    let f2 = fx(&e.url(), Some("T-視窗甲"));
    assert_eq!(go(&f2.env, &["who"], "").0, 4);
}

fn quota(state: &str, resets_at: Option<&str>) -> Value {
    json!({"state": state, "window": null, "resets_at": resets_at, "read_at": "2026-12-27T12:12:00Z"})
}

#[test]
fn who_額度_有給才多一段_別的主人沒有_json_原樣帶出() {
    let used_up = quota("exhausted", Some("2026-12-27T14:30:00Z"));
    let listed = json!({"members": [
        {"id": "W", "name": "公司機", "agents": [{"name": "asn真", "quota": used_up}, {"name": "別人的"}], "offline_agents": [{"name": "舊視窗", "quota": quota("unknown", None)}]},
        {"id": "T", "name": "家用機", "agents": [{"name": "雯雯", "quota": quota("ok", None)}]},
    ]});
    let b = Fake::start(move |_: &Req, _| Resp::ok(listed.clone()));
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, out, err) = go(&f.env, &["who"], "");
    assert_eq!(c, 0, "{err}");
    assert_eq!(out.lines().collect::<Vec<_>>(), vec![
        "T/雯雯\t在線\t家用機（本機）\t額度還夠",
        "W/asn真\t在線\t公司機\t額度用完了，12/27 22:30 恢復",
        "W/別人的\t在線\t公司機",
        "W/舊視窗\t離線\t公司機\t查不到額度",
    ]);
    assert_eq!(b.of("list")[0].param("quota").as_deref(), Some("1"));
    let (_, out, _) = go(&f.env, &["who", "公司機", "--json"], "");
    let v: Value = serde_json::from_str(out.trim()).unwrap();
    assert_eq!(v[0]["quota"], used_up);
    assert!(v[1].get("quota").is_none(), "{out}");
}

#[test]
fn who_額度的句子和提示的正本一樣() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/mail-tips.json")).unwrap();
    let (mut checked, mut states) = (0, std::collections::BTreeSet::new());
    for case in vectors["cases"].as_array().unwrap() {
        for s in case["tips"]["status"].as_array().into_iter().flatten() {
            let said = quota_text(&s["quota"]);
            assert!(!said.is_empty() && !said.contains('{') && case["text"].as_str().unwrap().contains(&format!("：{said}")), "{said}");
            states.insert(s["quota"]["state"].as_str().unwrap().to_string());
            checked += 1;
        }
    }
    assert!(checked >= 6 && states.len() == 4, "{states:?}");
    assert_eq!(quota_text(&quota("exhausted", Some("壞掉的時間"))), quota_text(&quota("exhausted", None)));
    assert_eq!(quota_text(&quota("沒看過的", None)), quota_text(&quota("unknown", None)));
}
