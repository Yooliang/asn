use super::*;
use crate::cli::send::window_fallback;

#[test]
fn _2498_只寫原名_名單是轉好的寫法也找得到_原字優先_別台的不猜() {
    let m = json!([
        {"id": "T", "agents": [{"name": "my-partner"}, {"name": "T-視窗甲"}], "offline_agents": []},
        {"id": "W", "agents": [{"name": "other-one"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&m, "my partner", "T"), Ok(("my-partner".to_string(), true)), "原名有空白，名單上是轉好的寫法");
    assert_eq!(window_fallback(&m, "My Partner", "T"), Ok(("my-partner".to_string(), true)), "轉好後一樣不分大小寫");
    assert_eq!(window_fallback(&m, "other one", "T"), Err(vec!["W/other-one".to_string()]), "轉好的只在別台：不猜，列候選");
    let both = json!([
        {"id": "T", "agents": [{"name": "a b"}, {"name": "a-b"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&both, "a b", "T"), Ok(("a b".to_string(), false)), "原字找得到就用原字，不被轉好的搶走");
}

#[test]
fn _2498_只寫原名寄信_改寄本機轉好寫法的視窗() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({"members": [
            {"id": "T", "agents": [{"name": "my-partner"}, {"name": "T-視窗甲"}], "offline_agents": []}
        ]})),
        "send" => Resp::ok(json!({"id": NEW_ID})),
        _ => Resp::ok(json!({})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, out, err) = go(&f.env, &["send", "--to", "my partner", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.starts_with(&format!("sent id={NEW_ID} to=T/my-partner from=T/T-視窗甲")), "{out}");
    assert!(err.contains("已改寄本機同名視窗 T/my-partner"), "{err}");
    let sends = b.of("send");
    assert_eq!(sends.len(), 1, "含空白的名字不可能是成員代號，直接查名單、不先寄");
    assert_eq!(no_cid(sends[0].json()), json!({"to_node": "T", "to_agent": "my-partner", "body": "x", "from_agent": "T-視窗甲", "expects_reply": false}));
}

#[test]
fn _2498_轉好名本機有_同時有序號版_不猜列候選() {
    let m = json!([
        {"id": "T", "agents": [{"name": "my-partner"}, {"name": "my-partner-2"}], "offline_agents": []}
    ]);
    assert_eq!(
        window_fallback(&m, "my partner", "T"),
        Err(vec!["T/my-partner".to_string(), "T/my-partner-2".to_string()]),
        "序號版可能是原名撞名加的，不猜是哪一個"
    );
    let higher = json!([
        {"id": "T", "agents": [{"name": "my-partner"}], "offline_agents": [{"name": "My-Partner-3"}]}
    ]);
    assert_eq!(
        window_fallback(&higher, "my partner", "T"),
        Err(vec!["T/my-partner".to_string(), "T/My-Partner-3".to_string()]),
        "更高序號、離線的序號版也算不確定"
    );
    let elsewhere = json!([
        {"id": "T", "agents": [{"name": "my-partner"}], "offline_agents": []},
        {"id": "W", "agents": [{"name": "my-partner-2"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&elsewhere, "my partner", "T"), Ok(("my-partner".to_string(), true)), "序號版只在別台，本機的照寄");
}

#[test]
fn _2498_原名沒有合規字元_不轉成夥伴_原字命中照舊() {
    let m = json!([
        {"id": "T", "agents": [{"name": "夥伴"}, {"name": "T-視窗甲"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&m, "___", "T"), Err(vec![]), "全符號名不落到夥伴");
    assert_eq!(window_fallback(&m, "ＡＢ", "T"), Err(vec![]), "全形英文字母沒有合規字元，不落到夥伴");
    assert_eq!(window_fallback(&m, "夥伴", "T"), Ok(("夥伴".to_string(), false)), "原字就是夥伴照舊找得到");
    let exact = json!([
        {"id": "T", "agents": [{"name": "___"}, {"name": "夥伴"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&exact, "___", "T"), Ok(("___".to_string(), false)), "原字有這個視窗照舊優先");
}

#[test]
fn _2498_只寫自己原名_轉好備援也擋寄給自己() {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "list" => Resp::ok(json!({"members": [
            {"id": "T", "agents": [{"name": "my-partner"}], "offline_agents": []}
        ]})),
        "send" => {
            let node = req.json()["to_node"].as_str().unwrap_or("").to_string();
            if node == "T" { Resp::ok(json!({"id": NEW_ID})) } else { Resp::json(400, json!({"error": "unknown_to_node"})) }
        }
        _ => Resp::ok(json!({})),
    });
    let f = fx(&b.url(), Some("my partner"));
    for typed in ["my partner", "my_partner", "my.partner", "My  Partner"] {
        let (c, _, err) = go(&f.env, &["send", "--to", typed, "--body", "x", "--no-reply"], "");
        assert_eq!(c, 1, "{typed}: {err}");
        assert!(err.contains("收件人就是你自己（T/my partner）"), "{typed}: {err}");
    }
    let sends = b.of("send");
    assert_eq!(sends.len(), 1, "只有 my_partner 像成員代號會先試寄一次，後端回 unknown_to_node 後查名單擋下");
    assert!(sends.iter().all(|r| r.json()["to_node"] != "T"), "擋下就不改寄給自己");
}

#[test]
fn _2498_轉好名長到五十九六十字_撞名序號是截斷後加序號_仍認得是序號版不猜() {
    for tail in [29usize, 30] {
        let raw = format!("{} {}", "甲".repeat(29), "乙".repeat(tail));
        let base = format!("{}-{}", "甲".repeat(29), "乙".repeat(tail));
        let cut = crate::bridge::name_gate::to_compliant(&raw, "", &|n| n == base);
        assert_ne!(cut, base, "撞名後要換成序號版");
        let m = json!([{"id": "T", "agents": [{"name": base.clone()}, {"name": cut.clone()}], "offline_agents": []}]);
        let got = window_fallback(&m, &raw, "T");
        assert_eq!(got, Err(vec![format!("T/{base}"), format!("T/{cut}")]), "本機有轉好名又有截斷的序號版：不猜，兩個都列");
    }
}

#[test]
fn _2498_轉好名只有別台_本機只有序號版_候選也列本機序號版() {
    let m = json!([
        {"id": "T", "agents": [{"name": "my-partner-2"}], "offline_agents": []},
        {"id": "W", "agents": [{"name": "my-partner"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&m, "my partner", "T"), Err(vec!["W/my-partner".to_string(), "T/my-partner-2".to_string()]));
}

#[test]
fn _2498_序號版的判斷_序號從二起_不收零開頭與別的名字() {
    use crate::bridge::name_gate::is_numbered_variant as v;
    assert!(v("my-partner", "my-partner-2"));
    assert!(v("my-partner", "my-partner-10"));
    assert!(!v("my-partner", "my-partner-1"));
    assert!(!v("my-partner", "my-partner-02"));
    assert!(!v("my-partner", "my-partner-"));
    assert!(!v("my-partner", "my-partner-x"));
    assert!(!v("my-partner", "other-2"));
    assert!(!v("my-partner", "my-partner"));
    let base = format!("{}-{}", "甲".repeat(29), "乙".repeat(30));
    let cut = crate::bridge::name_gate::to_compliant(&format!("{} {}", "甲".repeat(29), "乙".repeat(30)), "", &|n| n == base);
    assert!(v(&base, &cut));
}

#[test]
fn _2498_原字只在別台_本機只有轉好寫法_與轉好名多個大小寫變體() {
    let m = json!([
        {"id": "T", "agents": [{"name": "my-partner"}], "offline_agents": []},
        {"id": "W", "agents": [{"name": "my partner"}], "offline_agents": []}
    ]);
    assert_eq!(window_fallback(&m, "my partner", "T"), Err(vec!["W/my partner".to_string()]), "原字只在別台：不猜到本機轉好的、列候選");
    let cases = json!([{"id": "T", "agents": [{"name": "My-Partner"}, {"name": "my-partner"}], "offline_agents": []}]);
    assert_eq!(window_fallback(&cases, "my partner", "T"), Err(vec!["T/My-Partner".to_string(), "T/my-partner".to_string()]), "轉好名有兩個大小寫變體：不猜");
}
