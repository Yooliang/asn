fn lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

fn body<'a>(src: &'a str, start: &str, end: &str) -> &'a str {
    let from = src.find(start).unwrap_or_else(|| panic!("找不到 {start}"));
    let rest = &src[from..];
    &rest[..rest.find(end).unwrap_or(rest.len())]
}

#[test]
fn _4188_外掛切模型的等待上限一定經過_local_wait_ms() {
    let src = lf(include_str!("../mod_ops.rs"));
    let src = src.as_str();
    let f = body(src, "fn model_via_plugin", "fn command_target");
    assert!(f.contains("local_wait_ms(self.env.mod_wait_ms())"), "外掛等待沒有套本機一百秒的上限：{f}");
}

#[test]
fn _4188_桌面命令的外層逾時只用_MODEL_SWITCH_OUTER_SECS_不另寫死() {
    let src = lf(include_str!("../../../launch/mod.rs"));
    let src = src.as_str();
    let f = body(src, "pub async fn model_switch_run", "\n}\n");
    assert!(f.contains("Duration::from_secs(MODEL_SWITCH_OUTER_SECS)"), "外層逾時沒用共用常數：{f}");
    assert_eq!(f.matches("from_secs(").count(), 1, "外層逾時不能另寫死秒數：{f}");
}

#[test]
fn _4188_桌面命令實際跑的等待參數是_Timing_real() {
    let src = lf(include_str!("../../../vendors/claude/claude_switch.rs"));
    let src = src.as_str();
    let f = body(src, "pub fn model_switch_run", "\n}\n");
    assert!(f.contains("&Timing::real()"), "桌面命令沒有用正式的等待參數：{f}");
}

#[test]
fn _4188_函式結尾的比對_換行是_Windows_格式也不會延到檔尾() {
    let crlf = "fn a() {\r\n    x\r\n}\r\nfn b() {\r\n    y\r\n}\r\n";
    let src = lf(crlf);
    let f = body(&src, "fn a", "\n}\n");
    assert!(f.contains("x") && !f.contains("fn b") && !f.contains("y"), "{f}");
}
