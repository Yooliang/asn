use super::when::reset_when;
use super::*;
use serde_json::json;

const NOW: &str = "2026-12-29T00:00:00Z";

fn ms(iso: &str) -> i64 {
    parse_ts_ms(iso).unwrap()
}

fn ask(max_rows: usize) -> Ask<'static> {
    Ask { now: ms(NOW), offset_min: 480, lang: "zh-Hant", max_rows }
}

fn win(span: &str, pct: u8, resets_at: &str) -> Value {
    json!({ "name": span, "left_pct": pct, "resets_at": resets_at, "read_at": "2026-12-28T23:55:00Z", "read_node": "N" })
}

fn entry(vendor: &str, account: &str, windows: Vec<Value>) -> Value {
    json!({ "vendor": vendor, "account": account, "plan": "max", "windows": windows, "nodes": [{ "node": "N", "current": true }] })
}

fn pair(vendor: &str, account: &str, five: u8, week: u8, week_reset: &str) -> Value {
    entry(vendor, account, vec![win("five_hour", five, "2026-12-29T03:00:00Z"), win("weekly", week, week_reset)])
}

fn roster(accounts: Vec<Value>) -> Value {
    json!({ "now": NOW, "accounts": accounts })
}

fn sample() -> Value {
    roster(vec![
        pair("codex", "lin.work@example.com", 24, 63, "2027-01-02T01:00:00Z"),
        pair("claude", "office@example.com", 95, 97, "2027-01-04T01:00:00Z"),
        pair("claude", "lin.work@example.com", 72, 41, "2026-12-31T01:00:00Z"),
        entry("grok", "lin.work@example.com", vec![win("weekly", 57, "2027-01-01T01:00:00Z")]),
        pair("claude", "lin.home@example.com", 64, 88, "2026-12-30T01:00:00Z"),
    ])
}

fn names(rows: &[Row]) -> Vec<String> {
    rows.iter().map(|r| format!("{} {}", r.vendor, r.name)).collect()
}

#[test]
fn 放得下時同一家排在一起_最快到期的那家和那個帳號在前() {
    let v = view(&sample(), &ask(8));
    assert_eq!(names(&v.rows), ["claude lin.home", "claude lin.work", "claude office", "grok lin.work", "codex lin.work"]);
    assert_eq!(v.rows.iter().map(|r| r.first).collect::<Vec<_>>(), [true, false, false, true, true]);
    assert_eq!(v.rows.iter().map(|r| r.reset.as_str()).collect::<Vec<_>>(), ["週三", "週四", "週一", "週五", "週六"]);
    assert_eq!(v.more, "");
}

#[test]
fn 放不下時最快到期的先_其餘收成一行() {
    let v = view(&sample(), &ask(4));
    assert_eq!(names(&v.rows), ["claude lin.home", "claude lin.work", "grok lin.work", "codex lin.work"]);
    assert!(v.rows.iter().all(|r| r.first), "分散排時每列都要有廠牌圖示");
    assert_eq!(v.more, "還有 1 個帳號");
    assert_eq!(v.all.len(), 5);
}

#[test]
fn 沒有五小時的那格是空的_不寫字() {
    let v = view(&sample(), &ask(8));
    let grok = v.rows.iter().find(|r| r.vendor == "grok").unwrap();
    assert_eq!(grok.five, None);
    assert_eq!(grok.word, None);
    assert_eq!(grok.week.as_ref().unwrap().text, "57%");
}

#[test]
fn 收成一條每家放最快到期而且還有剩的() {
    let v = view(&sample(), &ask(8));
    let brief: Vec<String> = v.briefs.iter().map(|b| format!("{} {} {} {}", b.vendor, b.name, b.cell.text, b.reset)).collect();
    assert_eq!(brief, ["claude lin.home 88% 週三", "codex lin.work 63% 週六", "grok lin.work 57% 週五"]);
}

#[test]
fn 用完的跳過_全部用完就放最早恢復的() {
    let used = |account: &str, reset: &str| pair("claude", account, 50, 0, reset);
    let one_left = roster(vec![used("a@x.com", "2026-12-30T01:00:00Z"), pair("claude", "b@x.com", 50, 9, "2027-01-02T01:00:00Z")]);
    assert_eq!(view(&one_left, &ask(8)).briefs[0].name, "b");
    let none_left = roster(vec![used("a@x.com", "2027-01-02T01:00:00Z"), used("b@x.com", "2026-12-31T01:00:00Z")]);
    let brief = &view(&none_left, &ask(8)).briefs[0];
    assert_eq!((brief.name.as_str(), brief.cell.text.as_str(), brief.reset_line.as_str()), ("b", "用完", "週四重置"));
}

#[test]
fn 沒有每週的帳號才比五小時() {
    let short = |account: &str, reset: &str| entry("claude", account, vec![win("five_hour", 50, reset)]);
    let v = view(&roster(vec![short("a.late@x.com", "2026-12-29T04:00:00Z"), short("b.early@x.com", "2026-12-29T02:00:00Z"), pair("claude", "week@x.com", 50, 50, "2027-01-03T01:00:00Z")]), &ask(8));
    assert_eq!(names(&v.rows), ["claude week", "claude b.early", "claude a.late"]);
}

#[test]
fn 要重新登入和讀不到的寫字並排最後_收起來時寫幾個要重新登入() {
    let mut lost = pair("claude", "lost@x.com", 50, 50, "2026-12-30T01:00:00Z");
    lost["nodes"] = json!([{ "node": "N", "current": true, "login_failed": true }]);
    let blind = entry("gemini", "blind@x.com", vec![]);
    let v = view(&roster(vec![blind, lost, pair("claude", "ok@x.com", 50, 50, "2027-01-02T01:00:00Z")]), &ask(1));
    assert_eq!(names(&v.rows), ["claude ok"]);
    assert_eq!(v.more, "還有 2 個帳號，1 個要重新登入");
    let words: Vec<&str> = v.all.iter().filter_map(|r| r.word.as_ref()).map(|w| w.text.as_str()).collect();
    assert_eq!(words, ["登入過期", "讀不到"]);
    assert!(v.all.iter().filter(|r| r.word.is_some()).all(|r| r.five.is_none() && r.week.is_none() && r.reset.is_empty()));
    assert_eq!(v.foot[0].text, "Claude lost 登入過期，用這個帳號開一次 Claude 就會恢復");
}

#[test]
fn 舊數字不留_五小時超過三十分鐘只收那一格() {
    let mut old = pair("claude", "a@x.com", 72, 41, "2026-12-31T01:00:00Z");
    for w in old["windows"].as_array_mut().unwrap() {
        w["read_at"] = json!("2026-12-28T23:12:00Z");
    }
    let v = view(&roster(vec![old.clone()]), &ask(8));
    assert_eq!((v.rows[0].five.as_ref().unwrap().text.as_str(), v.rows[0].week.as_ref().unwrap().text.as_str()), ("—", "41%"));
    assert_eq!(v.foot[0].text, "有的數字比較舊，等那台電腦回報");
    for w in old["windows"].as_array_mut().unwrap() {
        w["read_at"] = json!("2026-12-28T12:00:00Z");
    }
    assert_eq!(view(&roster(vec![old]), &ask(8)).rows[0].word.as_ref().unwrap().text, "讀不到");
}

#[test]
fn 過了重置時間不寫舊的剩餘() {
    let past = entry("claude", "a@x.com", vec![win("five_hour", 3, "2026-12-28T23:58:00Z"), win("weekly", 41, "2026-12-31T01:00:00Z")]);
    let v = view(&roster(vec![past]), &ask(8));
    assert_eq!(v.rows[0].five.as_ref().unwrap().text, "—");
    assert_eq!(v.foot[0].text, "Claude a 的5 小時已重置，待更新");
}

#[test]
fn 快用完時寫什麼時候重置和同一家還有誰能用() {
    let v = view(&roster(vec![pair("claude", "low@x.com", 6, 41, "2026-12-31T01:00:00Z"), pair("claude", "spare@x.com", 64, 88, "2027-01-02T01:00:00Z"), pair("codex", "other@x.com", 99, 99, "2027-01-02T01:00:00Z")]), &ask(8));
    assert_eq!(v.rows[0].five.as_ref().unwrap().level, "low");
    let foot: Vec<String> = v.foot.iter().map(|f| format!("{}|{}", f.strong, f.text)).collect();
    assert_eq!(foot, ["Claude low 快用完|，約 3 小時後重置", "|spare 還剩 64%"]);
}

#[test]
fn 小塊的環放剩最少的那種_第一行是它自己的重置時間() {
    let v = view(&sample(), &ask(8));
    let ring = |short: &str| v.rows.iter().find(|r| r.key == format!("claude|{short}@example.com")).unwrap().ring.clone();
    assert_eq!((ring("lin.work").cell.text.as_str(), ring("lin.work").lines), ("41%", vec!["週四 09:00 重置".to_string(), "5 小時剩 72%".to_string()]));
    assert_eq!((ring("lin.home").cell.text.as_str(), ring("lin.home").lines), ("64%", vec!["約 3 小時後重置".to_string(), "每週剩 88%".to_string()]));
}

#[test]
fn 同一家信箱前段一樣時寫完整信箱() {
    let v = view(&roster(vec![pair("claude", "lin@a.com", 50, 50, "2026-12-31T01:00:00Z"), pair("claude", "lin@b.com", 50, 50, "2027-01-01T01:00:00Z"), pair("codex", "lin@a.com", 50, 50, "2027-01-02T01:00:00Z")]), &ask(8));
    assert_eq!(names(&v.rows), ["claude lin@a.com", "claude lin@b.com", "codex lin"]);
}

#[test]
fn 不再回報五小時的帳號不拿那格來排() {
    let mut e = pair("claude", "a@x.com", 72, 41, "2026-12-31T01:00:00Z");
    e["windows"][0]["read_at"] = json!("2026-12-28T20:00:00Z");
    assert_eq!(view(&roster(vec![e]), &ask(8)).rows[0].five, None);
    let mut ultra = pair("claude", "a@x.com", 72, 41, "2026-12-31T01:00:00Z");
    ultra["plan"] = json!("claude_ultra");
    assert_eq!(view(&roster(vec![ultra]), &ask(8)).rows[0].five, None);
}

#[test]
fn 重置時間的字和畫面同一份案例() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/quota-reset-when.json")).unwrap();
    let ask = Ask { now: ms(vectors["now"].as_str().unwrap()), offset_min: vectors["offset_min"].as_i64().unwrap(), lang: "zh-Hant", max_rows: 8 };
    for c in vectors["cases"].as_array().unwrap() {
        assert_eq!(reset_when(parse_ts_ms(c["resets_at"].as_str().unwrap()), &ask), c["text"].as_str().unwrap(), "{c}");
    }
}

#[test]
fn 用完與過期的判斷和額度共用案例一致() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/quota-state.json")).unwrap();
    for c in vectors["cases"].as_array().unwrap() {
        let now = c["now"].as_str().or(vectors["now"].as_str()).unwrap();
        let e = json!({ "vendor": c["vendor"].as_str().unwrap_or("claude"), "account": "a@x.com", "plan": c["plan"], "windows": c["windows"], "nodes": [{ "node": "N", "current": true }] });
        let v = view(&roster(vec![e]), &Ask { now: ms(now), offset_min: 0, lang: "zh-Hant", max_rows: 8 });
        let used = v.briefs[0].cell.text == "用完" && !v.briefs[0].reset.is_empty();
        assert_eq!(used, c["ui"]["exhausted"] == true, "{c}");
    }
}

#[test]
fn 名單是空的或格式不對時沒有列() {
    for r in [json!({}), json!({ "accounts": [] }), json!({ "accounts": [{ "vendor": "claude" }, 3] })] {
        let v = view(&r, &ask(8));
        assert!(v.rows.is_empty() && v.briefs.is_empty() && v.more.is_empty() && v.foot.is_empty());
    }
}

#[test]
fn 算好的樣子和畫面測試吃的是同一份() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../shared/test-vectors/quota-widget-view.json");
    let doc: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 7);
    for c in cases {
        let ask = Ask { now: ms(doc["now"].as_str().unwrap()), offset_min: doc["offset_min"].as_i64().unwrap(), lang: doc["lang"].as_str().unwrap(), max_rows: c["max_rows"].as_u64().unwrap() as usize };
        assert_eq!(serde_json::to_value(view(&c["roster"], &ask)).unwrap(), c["view"], "{}", c["name"]);
    }
}
