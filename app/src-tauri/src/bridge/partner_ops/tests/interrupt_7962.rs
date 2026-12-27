use super::*;

#[test]
fn _7962_停下這一輪_交給工作者_停下了與本來就沒在做分得開_停不下來照實回() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini", "閒著"]);
    let res = acp_run(&r, "interrupt", json!({}));
    assert_eq!((res.status, res.detail.as_str(), res.result.unwrap()["halted"].clone()), ("ok", "已停下這一輪，對話留著；寄件人會收到「沒有做完」", json!(true)));
    let res = r.run("interrupt", json!({ "name": "閒著" }));
    assert_eq!((res.status, res.detail.as_str(), res.result.unwrap()["halted"].clone()), ("ok", "它現在沒有在做信，不用停", json!(false)));
    *a.fail_with.lock().unwrap() = Some("還沒停下來，稍後再看一次名單".into());
    let res = acp_run(&r, "interrupt", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "還沒停下來，稍後再看一次名單"));
    assert_eq!(*a.calls.lock().unwrap(), ["halt Gemini", "halt 閒著", "halt Gemini"]);
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "不用名稱找程序、不開視窗");
}

#[test]
fn _7962_停下這一輪_遠端開關關著不做_還沒接的引擎回不支援() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    let res = acp_run(&r, "interrupt", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF));
    assert!(a.calls.lock().unwrap().is_empty());
    let r = rig(Opt::default());
    let res = r.run("interrupt", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED));
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}
