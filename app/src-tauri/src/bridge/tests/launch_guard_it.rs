//! #2903 補測試（原始碼守門）：預先指定對話編號的三個接點，斷了功能會無聲失效（開窗照開、只是認不回預留的編號）。
//! ①遠端開窗把 `--session-id` 放進實際開窗的命令列；②正式環境自己覆寫指定開窗；③啟動時把登記入口接上。
//! 還原驗證：拿掉 `start_remote_window` 的 `with_fresh_session` 呼叫 → ①紅；拿掉 `SystemEnv` 的 `start_fresh` → ②紅；拿掉 `start_run.rs` 的 `set_inherit` → ③紅。

fn src(rel: &str) -> String {
    crate::settings::src_scan::module_source(rel).replace("\r\n", "\n")
}

/// 從 `start` 開始、到下一個 `\n}\n`（頂層結尾）為止
fn top_fn<'a>(s: &'a str, start: &str) -> &'a str {
    let from = s.find(start).unwrap_or_else(|| panic!("找不到 {start}"));
    let rest = &s[from..];
    &rest[..rest.find("\n}\n").unwrap_or_else(|| panic!("{start} 沒有結尾"))]
}

#[test]
fn _2903_遠端開窗有對話編號時_真的把_session_id_放進實際開窗的命令列() {
    let s = src("launch/local.rs");
    let body = top_fn(&s, "pub fn start_remote_window(");
    let call = body.find("args = fresh_session::with_fresh_session(&command, &args, sid, name);").expect("有對話編號時要把命令列改寫成帶 --session-id 的版本，結果存回 args");
    assert!(body[..call].contains("if let Some(sid) = session"), "改寫只在有對話編號時做");
    let model = body.find("args = final_remote_args(").expect("套型號");
    let spawn = body.find("start_window_split(name, &command, &args,").expect("實際開窗用的就是 args");
    assert!(call < model && model < spawn, "順序：先放對話編號、再套型號、最後開窗；改寫的結果要進得了實際開窗的命令列");
    // 改寫本身走換班開新對話同一個出口，命令列恰好一個 --session-id
    let helper = top_fn(&s, "pub(crate) fn with_fresh_session(");
    assert!(helper.contains("rewrite_args_fresh_session(&full, session"), "要走 rewrite_args_fresh_session，不另寫一份：{helper}");
}

#[test]
fn _2903_正式環境的指定開窗自己覆寫_不靠預設退回一般開窗_而且帶對話編號開窗() {
    let s = src("bridge/launcher.rs");
    let imp = &s[s.find("impl LaunchEnv for SystemEnv").expect("找不到正式環境")..];
    let imp = &imp[..imp.find("\n}\n").unwrap()];
    let from = imp.find("fn start_fresh(&self").expect("SystemEnv 要有自己的 start_fresh（沒覆寫就會悄悄退回一般開窗，預留的編號認不回來）");
    let rest = &imp[from..];
    let f = &rest[..rest.find("\n    }\n").unwrap()];
    assert!(f.contains("self.open(config, profile, title, cwd, pi_args, model, Some(session))"), "start_fresh 要帶著對話編號走開窗本體：{f}");
    // 對照：一般開窗不帶對話編號
    assert!(imp.contains("self.open(config, profile, name, cwd, pi_args, model, None)"), "一般開窗不帶對話編號");
    // 預設做法（測試用的環境不覆寫）退回一般開窗；正式環境不能靠它
    let trait_part = &s[..s.find("impl LaunchEnv for SystemEnv").unwrap()];
    assert!(trait_part.contains("fn start_fresh(&self, config: &LaunchConfig"), "介面上有預設的 start_fresh");
}

#[test]
fn _2903_啟動時建好夥伴遠端操作之後_把登記入口接給開窗用的_launcher() {
    let s = src("bridge/mod/start_run.rs");
    let made = s.find("let ops = PartnerOps::system(").expect("建夥伴遠端操作");
    let hook = s[made..].find("l.set_inherit(Arc::new(move |session, id| ops2.note_launch_inherit(session, &id)));").expect("建好之後要把 note_launch_inherit 接給 launcher（沒接＝登記沒人收、功能無聲失效）") + made;
    let handed = s.find("core.set_partner_ops(ops);").expect("把 ops 交給橋核心");
    assert!(made < hook && hook < handed, "順序：建 ops → 接登記入口（用 ops 的複本）→ 把 ops 交給橋核心");
    assert!(s[..hook].contains("Launcher::new("), "接的是這裡剛建好的 launcher");
}
