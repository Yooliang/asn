use super::*;

fn req(model: &str, effort: Option<&str>) -> SwitchRunReq {
    SwitchRunReq { model: model.into(), effort: effort.map(String::from), ..run_req() }
}

fn reopened(e: &Env, f: &Fake, r: &SwitchRunReq) -> (Value, Vec<String>) {
    let argv: RefCell<Vec<String>> = RefCell::new(vec![]);
    let count = RefCell::new(0);
    let out = run_with(f, &e.dir, r, &|plan| {
        *count.borrow_mut() += 1;
        *argv.borrow_mut() = plan.argv.clone();
        write_session(&e.dir, 500, "sid-220", &plan.name, "idle", e.work.to_str().unwrap());
        f.alive.borrow_mut().insert(500);
        Ok(())
    }, &quick());
    assert_eq!(*count.borrow(), 1, "只能重開一次：{out}");
    (out, argv.into_inner())
}

fn efforts(argv: &[String]) -> Vec<&str> {
    argv.windows(2).filter(|w| w[0] == "--effort").map(|w| w[1].as_str()).collect()
}

#[test]
fn _6993_重開時模型與思考強度一起帶_只重開一次() {
    let (e, f) = env("idle");
    let (r, argv) = reopened(&e, &f, &req("claude-opus-5-5", Some("high")));
    assert_eq!((&r["ok"], &r["model"], &r["effort"]), (&json!(true), &json!("claude-opus-5-5"), &json!("high")), "{r}");
    assert_eq!(current_model(&argv).as_deref(), Some("claude-opus-5-5"));
    assert_eq!(efforts(&argv), ["high"]);
    assert!(r["manual"].as_str().unwrap().contains("--effort high"), "{r}");
}

#[test]
fn _6993_只換思考強度_原本的模型照帶() {
    let (e, f) = env("idle");
    let (_, argv) = reopened(&e, &f, &req("", Some("max")));
    assert_eq!((current_model(&argv).as_deref(), efforts(&argv)), (Some("opus"), vec!["max"]));
    let (e, f) = env("idle");
    f.cmd.borrow_mut().insert(220, "claude.exe -n 擁有者".into());
    let (_, argv) = reopened(&e, &f, &req("", Some("low")));
    assert_eq!((current_model(&argv), efforts(&argv)), (None, vec!["low"]), "原本沒指定模型就照樣不指定");
}

#[test]
fn _6993_只換模型_原本開窗帶的思考強度不動() {
    let (e, f) = env("idle");
    f.cmd.borrow_mut().insert(220, "claude.exe --effort xhigh --model opus -n 擁有者".into());
    let (_, argv) = reopened(&e, &f, &req("sonnet", None));
    assert_eq!((current_model(&argv).as_deref(), efforts(&argv)), (Some("sonnet"), vec!["xhigh"]));
}

#[test]
fn _6993_舊的思考強度全部拿掉_雙橫線後面的字不動() {
    let old = v(&["node", "cli.js", "--effort", "low", "-n", "甲", "--effort=max", "--", "--effort", "low"]);
    assert_eq!(with_effort(old, "high"), v(&["node", "cli.js", "--effort", "high", "-n", "甲", "--", "--effort", "low"]));
}

#[test]
fn _6993_不合法或什麼都沒選_不關視窗() {
    for (model, effort, why) in [("", None, "沒有選要換的模型或思考強度"), ("sonnet", Some("ultra"), "思考強度不合法"), ("", Some("high --model x"), "思考強度不合法"), ("-x", Some("high"), "模型名稱不合法")] {
        let (e, f) = env("idle");
        let r = run_with_plugin(&f, &e.dir, &req(model, effort), &|_| panic!("不該問外掛"), &|_| panic!("不該重開"), &quick());
        assert_eq!((&r["stage"], &r["reason"]), (&json!("check"), &json!(why)), "{r}");
        assert!(f.terminated.borrow().is_empty());
    }
}

#[test]
fn _6993_查詢回開窗帶的思考強度_沒帶或不認得就不回() {
    for (cmd, want) in [("claude.exe --effort high", Some("high")), ("claude.exe --effort=low --effort max", Some("max")), ("claude.exe", None), ("claude.exe --effort 超高", None), ("claude.exe -- --effort high", None)] {
        let (e, f) = env("idle");
        f.cmd.borrow_mut().insert(220, cmd.into());
        let q = serde_json::to_value(query_with(&f, &e.dir, &query_req(Some(220)))).unwrap();
        assert_eq!(q.get("effort").and_then(Value::as_str), want, "{cmd}");
    }
}

#[test]
fn _6993_畫面沒帶思考強度的舊請求照收() {
    let partner = crate::bridge::alert_key::test_partner("擁有者").to_string();
    let r: SwitchRunReq = serde_json::from_value(json!({ "partner_id": partner, "pid": 220, "sessionId": "sid-220", "model": "opus" })).unwrap();
    assert_eq!((r.wanted_model(), r.effort.as_deref()), (Some("opus"), None));
    let r: SwitchRunReq = serde_json::from_value(json!({ "partner_id": partner, "pid": 220, "sessionId": "sid-220", "effort": "high" })).unwrap();
    assert_eq!((r.wanted_model(), r.effort.as_deref()), (None, Some("high")));
}
