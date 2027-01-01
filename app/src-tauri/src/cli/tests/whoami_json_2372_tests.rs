use super::*;
use std::sync::Mutex;

const SAMPLE: &str = include_str!("../../../../test/fixtures/whoami.json");

#[test]
fn _2372_whoami_json_印一行_跟代貼端測試用的樣本一字不差_不連後台() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    for argv in [["send", "--whoami", "--json"], ["send", "--json", "--whoami"]] {
        let (c, out, err) = go(&f.env, &argv, "");
        assert_eq!((c, out.as_str(), err.as_str()), (0, SAMPLE.replace("\r\n", "\n").as_str(), ""));
    }
    assert_eq!(b.count(), 0);
}

#[test]
fn _2372_whoami_json_的_key_就是群組認得的那個身分() {
    let me = Arc::new(Mutex::new(String::new()));
    let seen = me.clone();
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "客服群", "mine": [{"member": seen.lock().unwrap().clone()}]}]})),
        "room_post" => Resp::ok(json!({"seq": 7})),
        _ => Resp::json(400, json!({"error": "bad_request"})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (_, out, _) = go(&f.env, &["send", "--whoami", "--json"], "");
    *me.lock().unwrap() = serde_json::from_str::<Value>(&out).unwrap()["key"].as_str().unwrap().into();
    let (c, _, err) = go(&f.env, &["send", "--room", "客服群", "--body", "好了"], "");
    assert_eq!((c, b.of("room_post").len()), (0, 1), "{err}");
}

#[test]
fn _2372_認不出自己是誰_照寄信那樣說原因_不印_json() {
    let mut f = fx("http://127.0.0.1:1", Some("T-視窗甲"));
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1u32, "x.exe".to_string()))].into_iter().collect()));
    let (c, out, err) = go(&f.env, &["send", "--whoami", "--json"], "");
    assert_eq!((c, out.as_str()), (2, ""), "{err}");
    assert!(err.contains("找不到呼叫者所屬的 Claude 視窗"), "{err}");
    let (c, out, err) = go(&fx("http://127.0.0.1:1", None).env, &["send", "--whoami", "--json"], "");
    assert_eq!((c, out.as_str()), (2, ""), "{err}");
    assert!(err.contains("沒有名字"), "{err}");
}

#[test]
fn _2372_json_只跟_whoami_一起用_單獨給照舊說不認得_信也不寄() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply", "--json"], "");
    assert_eq!(c, 1);
    assert!(err.starts_with("不認得的參數 --json"), "{err}");
    assert!(err.contains("--whoami --json") && err.contains("partner_id"), "用法要講得出怎麼用：{err}");
    assert_eq!(b.count(), 0);
}
