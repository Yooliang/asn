use super::*;

const NEW_SENTENCE: &str = "等了 0 秒 還沒收到回報，模型可能還沒換。Claude 可能正在問你要不要切換，請到那個視窗回答；按了同意之後仍會換。沒看到確認框，就是視窗還在忙，這次沒換。";

fn busy_rig() -> Rig {
    let r = rig(Opt { status: "busy", mod_wait: 30, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "busy" }));
    r
}

#[test]
fn _4213_切換模型逾時_講可能沒換_叫人到那個視窗回答_沒看到確認框才是視窗在忙() {
    let r = busy_rig();
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, NEW_SENTENCE);
    assert!(res.detail.contains("可能") && res.detail.contains("請到那個視窗") && res.detail.contains("按了同意之後仍會換"), "{}", res.detail);
    assert!(!res.detail.contains("沒有切換模型"), "{}", res.detail);
    assert!(!r.control.join("sid-220.json").exists(), "逾時後外掛不能再補做");
    assert!(r.launched().is_empty() && r.terminated().is_empty());
}

#[test]
fn _4213_逾時句尾講明沒看到確認框就是視窗還在忙_這次沒換() {
    let text = super::mod_ops::model_wait_text(30);
    assert!(text.ends_with("沒看到確認框，就是視窗還在忙，這次沒換。"), "{text}");
    assert!(text.contains("沒看到確認框") && text.contains("視窗還在忙") && text.contains("這次沒換"), "{text}");
    assert!(text.chars().count() <= 200, "{}", text.chars().count());
    let r = busy_rig();
    let compact = r.ops.command_blocking(&job_for_220(&r, "compact", ""), "sid-220").1;
    assert!(!compact.contains("沒看到確認框"), "{compact}");
}

#[test]
fn _4213_等待時間_整分鐘照舊_有零頭寫幾分幾秒_本機一百秒不再說一分鐘() {
    assert_eq!(wait_text(100_000), "1 分 40 秒");
    assert_eq!(wait_text(600_000), "10 分鐘");
    assert_eq!(wait_text(60_000), "1 分鐘");
    assert_eq!(wait_text(59_000), "59 秒");
    assert_eq!(wait_text(0), "0 秒");
    assert_eq!(wait_text(3_600_000), "60 分鐘");
    assert_eq!(wait_text(125_000), "2 分 5 秒");
    let local = super::mod_ops::local_wait_ms(600_000);
    assert!(super::mod_ops::model_wait_text(local).starts_with("等了 1 分 40 秒 還沒收到回報"), "{}", super::mod_ops::model_wait_text(local));
    assert!(super::mod_ops::model_wait_text(600_000).starts_with("等了 10 分鐘 還沒收到回報"));
}

#[test]
fn _4213_信件打_model_加參數逾時_與切換模型同一句() {
    let r = busy_rig();
    let from_op = r.run("model", json!({ "model": "haiku" })).detail;
    let (good, text) = r.ops.command_blocking(&job_for_220(&r, "model", "haiku"), "sid-220");
    assert!(!good);
    assert_eq!(text, from_op);
    assert_eq!(text, NEW_SENTENCE);
    assert!(!r.control.join("sid-220.json").exists(), "逾時後外掛不能再補做");
}

#[test]
fn _4213_其他指令與沒帶參數的_model_逾時維持原句() {
    let r = busy_rig();
    assert_eq!(r.ops.command_blocking(&job_for_220(&r, "compact", ""), "sid-220"), (false, "等了 0 秒 視窗還在忙，沒執行 /compact".to_string()));
    assert_eq!(r.ops.command_blocking(&job_for_220(&r, "compact", "全部"), "sid-220"), (false, "等了 0 秒 視窗還在忙，沒執行 /compact".to_string()));
    assert_eq!(r.ops.command_blocking(&job_for_220(&r, "model", ""), "sid-220"), (false, "等了 0 秒 視窗還在忙，沒執行 /model".to_string()));
}

#[test]
fn _4213_改名逾時維持原句() {
    let r = busy_rig();
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, "等了 0 秒 視窗還在忙，沒有改名");
}

#[test]
fn _4213_逾時要寫進_log_帶動作_視窗編號與等了多久() {
    let r = busy_rig();
    r.run("model", json!({ "model": "sonnet" }));
    assert!(r.log.has("control timeout") && r.log.has("op=model") && r.log.has("sid=sid-220") && r.log.has("waited_ms=30"), "{:?}", r.log.recent());
    let r = busy_rig();
    r.ops.command_blocking(&job_for_220(&r, "model", "haiku"), "sid-220");
    assert!(r.log.has("op=command") && r.log.has("command=model") && r.log.has("sid=sid-220") && r.log.has("waited_ms=30"), "{:?}", r.log.recent());
    let r = busy_rig();
    r.run("rename", json!({ "new_name": "新名字" }));
    assert!(r.log.has("op=rename") && r.log.has("waited_ms=30"), "{:?}", r.log.recent());
}
