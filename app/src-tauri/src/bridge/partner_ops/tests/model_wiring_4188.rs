fn body<'a>(src: &'a str, start: &str, end: &str) -> &'a str {
    let from = src.find(start).unwrap_or_else(|| panic!("找不到 {start}"));
    let rest = &src[from..];
    &rest[..rest.find(end).unwrap_or(rest.len())]
}

#[test]
fn _4188_外掛切模型的等待上限一定經過_local_wait_ms() {
    let src = include_str!("../mod_ops.rs");
    let f = body(src, "fn model_via_plugin", "fn command_target");
    assert!(f.contains("local_wait_ms(self.env.mod_wait_ms())"), "外掛等待沒有套本機一百秒的上限：{f}");
}

#[test]
fn _4188_桌面命令的外層逾時只用_MODEL_SWITCH_OUTER_SECS_不另寫死() {
    let src = include_str!("../../../launch/mod.rs");
    let f = body(src, "pub async fn model_switch_run", "\n}\n");
    assert!(f.contains("Duration::from_secs(MODEL_SWITCH_OUTER_SECS)"), "外層逾時沒用共用常數：{f}");
    assert_eq!(f.matches("from_secs(").count(), 1, "外層逾時不能另寫死秒數：{f}");
}

#[test]
fn _4188_桌面命令實際跑的等待參數是_Timing_real() {
    let src = include_str!("../../../launch/switch.rs");
    let f = body(src, "pub fn model_switch_run", "\n}\n");
    assert!(f.contains("&Timing::real()"), "桌面命令沒有用正式的等待參數：{f}");
}
