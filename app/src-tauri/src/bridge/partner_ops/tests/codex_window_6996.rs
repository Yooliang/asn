use super::codex_manage_1917::{opened, Case, T};
use super::*;

const LINE: &str = "-c check_for_update_on_startup=false -s workspace-write";

fn using(c: &Case, status: &'static str, text: &str) {
    c.set_look(status);
    let file = c.r.tmp.path().join("rollout.jsonl");
    std::fs::write(&file, text).unwrap();
    c.desk.look.lock().unwrap().as_mut().unwrap().as_mut().unwrap().as_mut().unwrap().rollout = Some(file);
}

fn turn(model: &str, effort: &str) -> String {
    json!({ "type": "turn_context", "payload": { "model": model, "effort": effort } }).to_string() + "\n"
}

fn comes_back(c: &Case, with: &str) {
    let (os, desk, line) = (c.r.env.os.clone(), c.desk.clone(), format!(r"C:\npm\codex.exe {with} resume {T}"));
    c.desk.lets_go.store(true, Ordering::SeqCst);
    *c.r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        assert!(desk.open.lock().unwrap().is_empty(), "舊的那段對話要先放開，才開新的");
        desk.open.lock().unwrap().push(T.into());
        os.table.lock().unwrap().push(p(700, 100, "codex.exe"));
        os.alive.lock().unwrap().insert(700);
        os.cmd.lock().unwrap().insert(700, line.clone());
    }));
}

#[test]
fn issue_6996_詳情照對話檔最後一筆_對話檔讀不到才用後台記的() {
    let c = opened();
    using(&c, "busy", &(turn("gpt-6-sol", "low") + &turn("gpt-6-luna", "xhigh")));
    let v = c.run("info", json!({})).result.unwrap();
    assert_eq!((&v["model"], &v["effort"], &v["status"]), (&json!("gpt-6-luna"), &json!("xhigh"), &json!("busy")));
    using(&c, "idle", "");
    let v = c.run("info", json!({})).result.unwrap();
    assert_eq!((&v["model"], &v["effort"]), (&json!("gpt-6-sol"), &json!("high")));
}

#[test]
fn issue_6996_只換思考強度_型號照對話裡在用的帶_先放開對話再重開一次() {
    let c = opened();
    using(&c, "idle", &turn("gpt-6-luna", "low"));
    comes_back(&c, "-m gpt-6-luna -c model_reasoning_effort=max");
    let r = c.run("model", json!({ "effort": "max" }));
    assert_eq!(r.status, "ok", "{}", r.detail);
    assert_eq!(r.result.unwrap(), json!({ "engine": "codex", "pid": 700, "model": "gpt-6-luna", "effort": "max" }));
    let plans = c.r.launched();
    assert_eq!(plans.len(), 1);
    assert_eq!((plans[0].0.as_str(), &plans[0].1), ("小寇", &c.r.work), "分頁名字用現名，開在原本的資料夾");
    assert_eq!(plans[0].2[plans[0].2.len() - 10..].join(" "), format!("{LINE} -m gpt-6-luna -c model_reasoning_effort=max resume {T}"));
    let mut dead = c.r.terminated();
    dead.sort_unstable();
    assert_eq!(dead, [610, 611], "別人的那個視窗不動");
}

#[test]
fn issue_6996_視窗裡開過新對話_重開接的是現在這段_不是命令列上的舊那段() {
    let c = opened();
    using(&c, "idle", &turn("gpt-6-sol", "high"));
    for pid in [610, 611] {
        let old = c.r.os().cmd.lock().unwrap()[&pid].replace(T, "小寇");
        c.r.os().cmd.lock().unwrap().insert(pid, old);
    }
    comes_back(&c, "-m gpt-6-luna -c model_reasoning_effort=high");
    let r = c.run("model", json!({ "model": "gpt-6-luna" }));
    assert_eq!(r.status, "ok", "{}", r.detail);
    assert_eq!(c.r.launched()[0].2.last().unwrap(), T);
}

#[test]
fn issue_6996_新視窗開了_但這段對話一直沒接回來_不算成功() {
    let c = opened();
    using(&c, "idle", &turn("gpt-6-sol", "high"));
    comes_back(&c, "-m gpt-6-luna -c model_reasoning_effort=high");
    let (back, desk) = (c.r.env.at_launch.lock().unwrap().take().unwrap(), c.desk.clone());
    *c.r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        back();
        desk.open.lock().unwrap().clear();
    }));
    let r = c.run("model", json!({ "model": "gpt-6-luna" }));
    assert!(r.status == "failed" && r.detail.contains("一直沒看到"), "{}", r.detail);
}

#[test]
fn issue_6996_正在做事_看不出忙不忙_沒選東西_開不了新視窗_本人沒開放_都不動原本的() {
    let ask = |c: &Case, extra: Value| c.run("model", extra).detail;
    let luna = || json!({ "model": "gpt-6-luna" });
    for status in ["busy", "unknown"] {
        let c = opened();
        using(&c, status, &turn("gpt-6-sol", "high"));
        assert!(ask(&c, luna()).contains("等它閒置"), "{status}");
        assert!(c.r.terminated().is_empty() && c.r.launched().is_empty(), "{status}");
    }
    let c = opened();
    using(&c, "idle", &turn("gpt-6-sol", "high"));
    assert!(ask(&c, json!({})).contains("沒有要換的項目"));
    assert!(ask(&c, json!({ "effort": "High;x" })).contains("思考強度不合法"));
    *c.r.env.blocked.lock().unwrap() = Some("這台沒有桌面".into());
    assert!(ask(&c, luna()).contains("原本的視窗沒有關閉"));
    let off = opened();
    using(&off, "idle", &turn("gpt-6-sol", "high"));
    off.r.env.allow_first.store(1, Ordering::SeqCst);
    assert_eq!(ask(&off, luna()), CONSENT_OFF);
    for x in [&c, &off] {
        assert!(x.r.terminated().is_empty() && x.r.launched().is_empty());
    }
}
