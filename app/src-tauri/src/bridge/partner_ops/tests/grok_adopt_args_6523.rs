use super::grok_adopt_close_6512::grok_active;
use super::*;

fn run(cmd: Option<&str>, fail: bool) -> (OpResult, Option<&'static str>, String) {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    match cmd {
        Some(c) => r.os().cmd.lock().unwrap().insert(7001, c.into()),
        None => r.os().cmd.lock().unwrap().remove(&7001),
    };
    if fail {
        r.env.grok_term.fail_open();
    }
    let res = adopt_run(&r, "grok #7001");
    let mode = r.env.grok_term.modes.lock().unwrap()[0];
    let log = r.log.recent().join("\n");
    (res, mode, log)
}

#[test]
fn _6523_原本的權限模式帶到新終端與手動指令_帶不過去的列名字不列值_讀不到就照講() {
    let line = "\"C:\\Program Files\\grok\\grok.exe\" --permission-mode default -m grok-4.7 --rules=sk-secret --always-approve 幫我看這個";
    let (res, mode, log) = run(Some(line), false);
    assert_eq!((res.status, mode), ("ok", Some("default")), "{}", res.detail);
    assert!(res.detail.contains("有 2 個啟動參數沒帶過來") && log.contains("--rules --always-approve"), "{} {log}", res.detail);
    let v = res.result.unwrap();
    assert_eq!((v["dropped_args"].clone(), v["args_read"].clone()), (json!(["--rules", "--always-approve"]), json!(true)));
    assert!(!format!("{v} {} {log}", res.detail).contains("sk-secret"), "值不進結果與記錄");
    let (res, mode, _) = run(Some(line), true);
    assert_eq!((res.status, mode), ("failed", Some("default")));
    assert!(res.detail.contains("--permission-mode") && !res.detail.contains("--model"), "手動指令也帶權限模式：{}", res.detail);
    let (res, mode, _) = run(None, false);
    assert_eq!((res.status, mode), ("ok", None));
    assert!(res.detail.contains("讀不到原本的啟動參數，用預設開") && res.result.unwrap()["args_read"] == json!(false), "{}", res.detail);
}

#[test]
fn _6523_第一句話裡有雙引號_權限模式照帶_話裡的字不當成參數() {
    let line = |args: &[&str]| crate::launch::local::win_cmdline(&args.iter().map(|a| a.to_string()).collect::<Vec<_>>());
    let (res, mode, _) = run(Some(&line(&["/usr/bin/grok", "5\" 的螢幕", "--permission-mode", "default"])), false);
    assert_eq!((res.status, mode), ("ok", Some("default")), "{}", res.detail);
    let (res, mode, log) = run(Some(&line(&["/usr/bin/grok", "為什麼 \"npm i --force now\" 會失敗"])), false);
    assert_eq!((res.status, mode), ("ok", None));
    assert!(!res.detail.contains("沒帶過來") && !log.contains("--force"), "{} {log}", res.detail);
}
