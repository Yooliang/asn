use super::*;

#[test]
fn 沒有工作資料夾_背景夥伴先擋下_再寫佇列() {
    let src = crate::settings::src_scan::module_source("launch/local.rs").replace("\r\n", "\n");
    let bg = src.find("if prof.mode == LaunchMode::Background {").unwrap();
    let (guard, queue) = (src[bg..].find("return Err(NO_WORK_DIR").unwrap(), src[bg..].find("enqueue_background(work_dir").unwrap());
    assert!(guard < queue);
}

#[test]
fn 本機開背景夥伴_型號放進佇列項目_這裡不寫型號記錄() {
    let src = crate::settings::src_scan::prod_source_of("launch/local.rs", crate::settings::src_scan::module_source("launch/local.rs"));
    assert!(!src.contains("acp_models::set("), "型號由工作者啟動成功後記");
    assert!(src.contains("enqueue_background(work_dir, &req.profile, &req.name, &launch_req.cwd, model, true)?;"), "選的型號要帶進佇列項目");
}

fn sv_wrap(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

// 路徑寫法只有 Windows 對得上（Linux 的 join 用 /）；這段也只有 Windows 開窗用得到
#[cfg(windows)]
#[test]
fn 包裝前解析_裸名照順序找_ps1_交給_powershell_其他不動() {
    let only = |names: &'static [&'static str]| move |p: &Path| names.iter().any(|n| p.to_string_lossy().ends_with(n));
    let path = Some(r"C:\a;C:\b b");
    assert_eq!(resolve_for_wrap(&sv_wrap(&["claude", "-n"]), path, &only(&[r"C:\b b\claude.cmd"])), sv_wrap(&[r"C:\b b\claude.cmd", "-n"]));
    assert_eq!(resolve_for_wrap(&sv_wrap(&["claude"]), path, &only(&[r"C:\a\claude.exe", r"C:\a\claude.cmd"]))[0], r"C:\a\claude.exe", "exe 優先");
    assert_eq!(resolve_for_wrap(&sv_wrap(&["找不到", "x"]), path, &only(&[])), sv_wrap(&["找不到", "x"]), "找不到就原樣，由包裝殼回無法啟動");
    assert_eq!(resolve_for_wrap(&sv_wrap(&[r"C:\x y\a.cmd", "q"]), path, &only(&[])), sv_wrap(&[r"C:\x y\a.cmd", "q"]), "有路徑不找");
    assert_eq!(resolve_for_wrap(&sv_wrap(&["powershell.exe", "-c"]), path, &only(&[r"C:\a\powershell.exe.exe"])), sv_wrap(&["powershell.exe", "-c"]), "有副檔名不找");
    let ps = resolve_for_wrap(&sv_wrap(&["claude", "中文 參數"]), path, &only(&[r"C:\a\claude.ps1"]));
    assert_eq!(ps[0], "powershell.exe");
    assert_eq!(&ps[5..], sv_wrap(&["-File", r"C:\a\claude.ps1", "中文 參數"]).as_slice());
    assert!(resolve_for_wrap(&[], path, &only(&[])).is_empty());
}

#[test]
fn 包裝殼的結束畫面_有中文_標記藏起來但內容還在() {
    let argv = mux_wrapped_argv(&sv_wrap(&["a.exe"]), "abc", None);
    let enc = argv.last().unwrap();
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, enc).unwrap();
    let wide: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let script = String::from_utf16(&wide).unwrap();
    assert!(script.contains("程式已結束"), "{script}");
    assert!(script.contains("[asn-exit abc ' + $code + ']') -ForegroundColor Black -BackgroundColor Black"), "{script}");
}

fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

const 起點: u64 = 1_700_000_000_000;

fn 工作階段(pid: u64, name: &str) -> Value {
    json!({ "pid": pid, "name": name, "kind": "interactive", "startedAt": 起點 + pid })
}

/// 假作業系統：只給程序表與命令列（程序一律活著），判活走共用的 live_process::live_claude_pid，不碰真的程序表
struct 假系統 {
    procs: Vec<super::super::switch::Proc>,
    cmd: Vec<(u32, String)>,
}

impl super::super::switch::Os for 假系統 {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.cmd.iter().find(|(p, _)| *p == pid).map(|(_, c)| c.clone())
    }
    fn processes(&self) -> Vec<super::super::switch::Proc> {
        self.procs.clone()
    }
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}

fn 程序(pid: u32, name: &str, cmd: Option<&str>) -> (super::super::switch::Proc, Option<(u32, String)>) {
    (super::super::switch::Proc { pid, ppid: 1, name: name.into() }, cmd.map(|c| (pid, c.to_string())))
}

fn 假環境(items: Vec<(super::super::switch::Proc, Option<(u32, String)>)>) -> 假系統 {
    假系統 { procs: items.iter().map(|(p, _)| p.clone()).collect(), cmd: items.into_iter().filter_map(|(_, c)| c).collect() }
}

fn 查同名_環境(engine: &str, name: &str, sessions: Vec<Value>, alive: &dyn Fn(u32) -> bool, os: &假系統) -> Option<u32> {
    let src = super::super::console_resolve::Sources { sessions, ..Default::default() };
    let table = super::super::switch::Os::processes(os);
    super::super::console::resolve_live_partner(engine, name, &src, alive, &|p| super::super::live_process::live_claude_pid(os, &table, p))
}

/// 一般情況：pid 對應的程序是互動中的 claude
fn 查同名(engine: &str, name: &str, sessions: Vec<Value>, alive: &dyn Fn(u32) -> bool) -> Option<u32> {
    let ids: Vec<u32> = sessions.iter().filter_map(|s| s.get("pid").and_then(Value::as_u64)).filter_map(|p| u32::try_from(p).ok()).collect();
    let os = 假環境(ids.iter().map(|p| 程序(*p, "claude.exe", Some("claude.exe --dangerously-skip-permissions"))).collect());
    查同名_環境(engine, name, sessions, alive, &os)
}

#[test]
fn 手開接回舊對話的視窗_startedAt比程序建立早很多_仍算活() {
    // 舊規則比對 startedAt 與程序建立時間，差超過容差就判不活而重複開窗；現在只看程序是不是互動中的 claude
    let ss = vec![json!({ "pid": 8936, "name": "B4正式", "kind": "interactive", "startedAt": 起點 - 3_600_000 })];
    assert_eq!(查同名("claude", "B4正式", ss, &|_| true), Some(8936));
}

#[test]
fn pid被別的程式重用_當作不在_照常開新的() {
    let ss = || vec![工作階段(8936, "B4正式")];
    for (name, cmd) in [("notepad.exe", None), ("chrome.exe", Some("chrome.exe --type=renderer"))] {
        let os = 假環境(vec![程序(8936, name, cmd)]);
        assert_eq!(查同名_環境("claude", "B4正式", ss(), &|_| true, &os), None, "{name} 不是 claude");
    }
    // 程序表裡找不到、命令列也讀不到：不算 claude
    assert_eq!(查同名_環境("claude", "B4正式", ss(), &|_| true, &假環境(vec![])), None);
    assert!(existing_partner_reply(None, || panic!("對不上就不該去切前景")).is_none());
}

#[test]
fn pid被Claude_Desktop或一次性呼叫接手_當作不在() {
    let ss = || vec![工作階段(8936, "B4正式")];
    for cmd in [
        r#""C:\Users\x\AppData\Local\AnthropicClaude\app-1.2.3\claude.exe" --type=renderer"#,
        r#""C:\Users\x\AppData\Local\AnthropicClaude\app-1.2.3\claude.exe""#,
        "claude.exe --type=gpu-process",
        "claude.exe -p 你好",
        "claude.exe --print hi",
    ] {
        let os = 假環境(vec![程序(8936, "claude.exe", Some(cmd))]);
        assert_eq!(查同名_環境("claude", "B4正式", ss(), &|_| true, &os), None, "{cmd}");
    }
    // node 版互動視窗仍算活
    let os = 假環境(vec![程序(8936, "node.exe", Some(r#"node.exe C:\x\claude\cli.js --resume abc"#))]);
    assert_eq!(查同名_環境("claude", "B4正式", ss(), &|_| true, &os), Some(8936));
}

#[test]
fn 對不上的舊記錄不擋住真正活著的同名夥伴() {
    let two = vec![工作階段(100, "B4正式"), 工作階段(200, "B4正式")];
    let os = 假環境(vec![程序(100, "claude.exe", Some("claude.exe")), 程序(200, "notepad.exe", None)]);
    assert_eq!(查同名_環境("claude", "B4正式", two, &|_| true, &os), Some(100));
}

#[test]
fn 同名夥伴還活著_不開新的_回existing並帶pid() {
    let live = 查同名("claude", "B4正式", vec![工作階段(8936, "B4正式")], &|_| true);
    assert_eq!(live, Some(8936));
    let mut called = false;
    let out = existing_partner_reply(live, || {
        called = true;
        json!({ "ok": true, "visible": true })
    })
    .expect("同名活夥伴要沿用，不能照常開新的");
    assert!(called, "要把它切到前景");
    assert_eq!(out["ok"], json!(true));
    assert_eq!(out["existing"], json!(true));
    assert_eq!(out["pid"], json!(8936));
    assert!(out.get("reason").is_none(), "切成功不帶原因");
}

#[test]
fn 切前景失敗仍回existing_附原因_不另開() {
    let out = existing_partner_reply(Some(8936), || json!({ "ok": false, "reason": "找不到這個夥伴的主控台視窗" })).unwrap();
    assert_eq!(out["existing"], json!(true));
    assert_eq!(out["pid"], json!(8936));
    assert_eq!(out["reason"], json!("找不到這個夥伴的主控台視窗"));
}

#[test]
fn 同名但已結束_照常開新的() {
    // 程序不在（舊視窗結束、mux 死窗格的 claude 也一樣不在）：不算活著
    let live = 查同名("claude", "B4正式", vec![工作階段(8936, "B4正式")], &|_| false);
    assert_eq!(live, None);
    assert!(existing_partner_reply(live, || panic!("沒有活的就不該去切前景")).is_none());
}

#[test]
fn 不同名_照常開新的() {
    let live = 查同名("claude", "B5測試", vec![工作階段(8936, "B4正式")], &|_| true);
    assert_eq!(live, None);
    assert!(existing_partner_reply(live, || panic!("不同名不該動別人的視窗")).is_none());
}

#[test]
fn 名稱比對_跟夥伴主控台查詢同一套_逐字相同才算同名() {
    // 沒有另外的正規化：開夥伴的名字本來就限英數、連字號與中文（valid_partner_name，不含空白），查詢也是逐字比對
    let ss = || vec![工作階段(8936, "B4正式")];
    assert_eq!(查同名("claude", "b4正式", ss(), &|_| true), None, "大小寫不同不算同名");
    assert_eq!(查同名("claude", "B4正式 ", ss(), &|_| true), None);
    assert!(!super::super::config::valid_partner_name("B4 正式"), "名字不可能含空白");
    // 同名多筆取最近啟動且活著的
    let two = vec![工作階段(100, "B4正式"), 工作階段(200, "B4正式")];
    assert_eq!(查同名("claude", "B4正式", two, &|p| p == 100), Some(100));
}

#[test]
fn 守門_開窗前先查同名活夥伴() {
    let src = crate::settings::src_scan::module_source("launch/local.rs");
    let f = src.split("pub fn partner_launch_local").nth(1).unwrap().split("pub(crate) enum ModelPlan").next().unwrap();
    let check = f.find("existing_partner_reply(").expect("本機開新夥伴要先查同名");
    assert!(f.contains("console::live_partner_pid("), "活著的判斷要用 console 的共用查法");
    assert!(f.contains("initial_dropped"), "同名夥伴已在跑時，填了的開場訊息要標示沒送出");
    for open in ["start_window_noted(", "open_pi_real("] {
        assert!(check < f.find(open).unwrap(), "查同名要在 {open} 之前");
    }
}

#[test]
fn 開新夥伴選型號_claude視窗帶model_內建通道記下_其他廠牌報錯() {
    assert_eq!(launch_model_plan("claude", false, ""), Ok(ModelPlan::None));
    assert_eq!(launch_model_plan("claude", false, "  "), Ok(ModelPlan::None), "空白＝不指定");
    assert_eq!(launch_model_plan("claude", false, "sonnet"), Ok(ModelPlan::Arg("sonnet".into())));
    assert!(launch_model_plan("", false, "opus").is_err(), "沒寫 engine 的自訂 profile 不補 --model");
    assert_eq!(launch_model_plan("gemini", true, "gemini-3.8-flash-high"), Ok(ModelPlan::Record("gemini-3.8-flash-high".into())));
    assert_eq!(launch_model_plan("codex", false, "gpt-5.5"), Ok(ModelPlan::Open("gpt-5.5".into())), "Codex 視窗：型號交給 codex_open 出口，不加 -m");
    assert_eq!(launch_model_plan("codex", false, ""), Ok(ModelPlan::None));
    assert!(launch_model_plan("codex", false, "a b").is_err(), "格式不對照樣擋");
    assert!(launch_model_plan("grok", false, "x-1").is_err(), "其他廠牌視窗仍不能指定");
    assert!(launch_model_plan("claude", false, "--dangerously").is_err(), "不能以 - 開頭（會被當成旗標）");
    assert!(launch_model_plan("claude", false, "a b").is_err());
    assert_eq!(launch_model_plan("claude", false, "opus[1m]"), Ok(ModelPlan::Arg("opus[1m]".into())));
    assert_eq!(launch_model_plan("gemini", true, "a:b@c+d"), Ok(ModelPlan::Record("a:b@c+d".into())));
}

#[test]
fn 帶型號_拿掉原有的model_補在最後() {
    let a = sv(&["--dangerously-skip-permissions", "-n", "小乙", "--model", "opus", "--remote-control", "小乙"]);
    assert_eq!(with_model_arg(&a, "haiku"), sv(&["--dangerously-skip-permissions", "-n", "小乙", "--remote-control", "小乙", "--model", "haiku"]));
    assert_eq!(with_model_arg(&sv(&["--model=opus", "-n", "x"]), "sonnet"), sv(&["-n", "x", "--model", "sonnet"]));
    assert_eq!(with_model_arg(&[], "sonnet"), sv(&["--model", "sonnet"]));
}

#[test]
fn 遠端型號參數_單一個_model_等號寫法_profile_自己寫的會拿掉() {
    let a = sv(&["--dangerously-skip-permissions", "-n", "小乙", "--model", "opus", "--remote-control", "小乙", "--model=haiku"]);
    let out = remote_model_args("claude", &a, "sonnet").unwrap();
    assert_eq!(out, sv(&["--dangerously-skip-permissions", "-n", "小乙", "--remote-control", "小乙", "--model=sonnet"]));
    assert_eq!(out.iter().filter(|x| x.as_str() == "--model" || x.starts_with("--model=")).count(), 1, "整串只會有一個 --model");
    assert_eq!(remote_model_args("claude", &[], "opus[1m]").unwrap(), sv(&["--model=opus[1m]"]), "統一規則放行的寫法照帶");
    assert_eq!(remote_model_args("claude", &sv(&["-n", "x"]), "anthropic/claude-sonnet-5-5").unwrap(), sv(&["-n", "x", "--model=anthropic/claude-sonnet-5-5"]));
}

#[test]
fn 遠端最終參數_帶型號剛好一個_model_等號_不帶型號原樣() {
    let a = sv(&["-n", "小乙", "--model", "opus", "--remote-control", "--model=haiku", "小乙"]);
    let out = final_remote_args("claude", &a, Some("sonnet")).unwrap();
    let models: Vec<&String> = out.iter().filter(|x| x.as_str() == "--model" || x.starts_with("--model")).collect();
    assert_eq!(models, vec!["--model=sonnet"], "剛好一個 --model=<值>，原本的兩種寫法都拿掉");
    assert!(!out.iter().any(|x| x == "opus" || x == "--model=haiku"));
    // 不帶型號：profile 自己的 --model 照舊
    assert_eq!(final_remote_args("claude", &a, None).unwrap(), a);
    assert_eq!(final_remote_args("codex", &a, None).unwrap(), a, "不帶型號不看廠牌");
    assert_eq!(final_remote_args("codex", &a, Some("x")), Err(MODEL_NO_VENDOR.to_string()));
}

#[test]
fn start_remote_window_真的經_final_remote_args_套型號() {
    let src = crate::settings::src_scan::module_source("launch/local.rs").replace("\r\n", "\n");
    let from = src.find("pub fn start_remote_window(").unwrap();
    let body = &src[from..from + src[from..].find("\n}\n").unwrap()];
    assert!(body.contains("args = final_remote_args(&prof.engine, &args, model)?"), "開窗前要用 final_remote_args 把型號套進最後的 argv");
    let call = body.find("final_remote_args(").unwrap();
    let spawn = body.find("start_window_split(").unwrap();
    assert!(call < spawn, "套型號要在開窗之前");
}

#[test]
fn 遠端開窗_型號與_pi_參數不並存_型號驗不過或用不上就在開窗之前回錯() {
    use super::super::profiles::Profile;
    let prof = |engine: &str| Profile { label: "x".into(), command: "C:\\fake\\x.exe".into(), args: vec![], engine: engine.into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() };
    let mut profiles = std::collections::HashMap::new();
    for (id, engine) in [("claude", "claude"), ("pi", "pi"), ("custom", ""), ("cx", "codex")] {
        profiles.insert(id.to_string(), prof(engine));
    }
    let cfg = super::super::config::LaunchConfig { profiles, cwd_allow: vec![], max_per_hour: 6 };
    let show = RemoteShow::test_hidden();
    let go = |id: &str, pi: &[String], model: Option<&str>| start_remote_window(&cfg, id, "n", ".", show, pi, model, None);
    assert!(go("pi", &[], Some("opus")).unwrap_err().contains("不能另外指定型號"));
    assert!(go("claude", &sv_wrap(&["--provider", "a", "--model", "b"]), Some("opus")).is_err(), "pi 參數只有 pi 收");
    assert_eq!(go("claude", &[], Some("a b")).unwrap_err(), MODEL_BAD);
    assert_eq!(go("claude", &[], Some("")).unwrap_err(), MODEL_BAD);
    assert_eq!(go("custom", &[], Some("opus")).unwrap_err(), MODEL_NO_ENGINE);
    assert_eq!(go("cx", &[], Some("opus")).unwrap_err(), MODEL_NO_VENDOR);
}

#[test]
fn 遠端型號參數_代號不合格或不是_claude_都回錯_不組參數() {
    for bad in ["", " ", "a b", "--x", "-x", "../x", "a//b", "a/", "a;b", "a\nb", &"a".repeat(101)] {
        assert_eq!(remote_model_args("claude", &sv(&["-n", "x"]), bad), Err(MODEL_BAD.to_string()), "{bad:?}");
    }
    assert_eq!(remote_model_args("", &[], "opus"), Err(MODEL_NO_ENGINE.to_string()), "沒寫 engine 的自訂 profile 不補");
    for engine in ["pi", "acp", "codex", "fake"] {
        assert_eq!(remote_model_args(engine, &[], "opus"), Err(MODEL_NO_VENDOR.to_string()), "{engine}");
    }
}

fn decode(enc: &str) -> String {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
    let u: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&u).unwrap()
}

#[test]
fn 彎單引號也加倍_路徑裡有它不會讓字串提前結束() {
    assert_eq!(ps_quote("it\u{2019}s"), "'it\u{2019}\u{2019}s'");
    assert_eq!(ps_quote("\u{2018}\u{201A}\u{201B}"), "'\u{2018}\u{2018}\u{201A}\u{201A}\u{201B}\u{201B}'");
    assert_eq!(ps_quote(r"C:\使用者\牧’陽"), "'C:\\使用者\\牧\u{2019}\u{2019}陽'");
    assert_eq!(ps_quote("a'\u{2019}b"), "'a''\u{2019}\u{2019}b'");
}

#[test]
fn windows_命令列_照_commandlinetoargvw_規則組() {
    let a = win_cmdline_arg;
    assert_eq!(a("plain"), "plain");
    assert_eq!(a(""), r#""""#);
    assert_eq!(a("a b"), r#""a b""#);
    assert_eq!(a("中文 牧陽"), r#""中文 牧陽""#);
    assert_eq!(a("中文"), "中文", "沒有空白與引號就原樣");
    assert_eq!(a(r#"a"b"#), r#""a\"b""#);
    assert_eq!(a(r#"he said "hi""#), r#""he said \"hi\"""#);
    assert_eq!(a(r"x\"), r"x\", "不含空白的結尾反斜線原樣");
    assert_eq!(a(r"C:\Program Files\x\"), r#""C:\Program Files\x\\""#, "結尾反斜線乘 2");
    assert_eq!(a(r"C:\a\b c"), r#""C:\a\b c""#, "路徑中間的反斜線不動");
    assert_eq!(a(r#"a\"b c"#), r#""a\\\"b c""#, "引號前的反斜線乘 2 再加 1");
    let args: Vec<String> = ["a\"b", "", "a b", "中文 牧陽", "x\\", "he said \"hi\"", "C:\\Program Files\\x\\", "it\u{2019}s"].iter().map(|s| s.to_string()).collect();
    // 反過來照規則拆回去要得到原參數
    let parsed = crate::launch::switch::parse_cmdline(&format!("prog {}", win_cmdline(&args)));
    assert_eq!(parsed[1..], args[..]);
}

fn decode_script(w: &[String]) -> String {
    let enc = &w[w.iter().position(|a| a == "-EncodedCommand").unwrap() + 1];
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
    let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&u).unwrap()
}

#[test]
fn 包裝腳本_標記放在_finally_被中斷時預設結束碼是_ctrl_c() {
    let w = mux_wrapped_argv(&["claude.exe".to_string()], "abc", None);
    let s = decode_script(&w);
    assert!(s.starts_with("$code = -1073741510\n"), "{s}");
    let fin = s.split("} finally {").nth(1).expect("要有 finally 區塊");
    assert!(fin.contains("[asn-exit abc '"), "標記在 finally 裡：{s}");
    assert!(fin.contains("$p.HasExited") && fin.contains("$code = $p.ExitCode"), "{s}");
    let before = s.split("} finally {").next().unwrap();
    assert!(!before.contains("[asn-exit"), "try／catch 裡不印標記：{s}");
}

#[test]
fn 包裝腳本_夥伴環境不帶_powershell_自己加的變數() {
    let s = decode_script(&mux_wrapped_argv(&["claude.exe".to_string()], "abc", Some(r"C:\mods;D:\m’x")));
    assert!(s.contains("$psi.EnvironmentVariables.Remove('PSExecutionPolicyPreference')"), "{s}");
    assert!(s.contains(r"$psi.EnvironmentVariables['PSModulePath'] = 'C:\mods;D:\m’’x'"), "還原成開窗時給的值（彎引號加倍）：{s}");
    let s = decode_script(&mux_wrapped_argv(&["claude.exe".to_string()], "abc", None));
    assert!(s.contains("$psi.EnvironmentVariables.Remove('PSModulePath')"), "沒給就移除：{s}");
}

#[test]
fn 包裝腳本_移除指定的名字_在啟動夥伴之前_名字裡的引號不會斷開字串() {
    let remove = ["CLAUDE_X".to_string(), "a'b".to_string()];
    let s = decode_script(&mux_wrapped_argv_env(&["claude.exe".to_string()], "abc", None, &remove));
    let at = s.find("$psi.EnvironmentVariables.Remove('CLAUDE_X')").expect("要移除");
    assert!(at < s.find("[Diagnostics.Process]::Start($psi)").unwrap(), "{s}");
    assert!(s.contains("$psi.EnvironmentVariables.Remove('a''b')"), "{s}");
    let none = decode_script(&mux_wrapped_argv(&["claude.exe".to_string()], "abc", None));
    assert!(!none.contains("CLAUDE_X"), "沒給就不多移除");
}

/// cmd /c 對後面字串的去引號規則（`cmd /?`）：第一個字元是引號時，同時符合四點才原樣（剛好兩個引號、中間沒有特殊字元、有空白、是執行檔名），
/// 否則拿掉第一個與最後一個引號
fn cmd_c_effective(line: &str) -> String {
    if !line.starts_with('"') {
        return line.to_string();
    }
    let quotes = line.matches('"').count();
    let keep = quotes == 2 && {
        let inner = &line[1..line.find('"').map(|_| line[1..].find('"').unwrap() + 1).unwrap()];
        let low = inner.to_ascii_lowercase();
        !inner.chars().any(|c| "&<>()@^|".contains(c)) && inner.chars().any(char::is_whitespace) && (low.ends_with(".cmd") || low.ends_with(".exe"))
    };
    if keep {
        return line.to_string();
    }
    let last = line.rfind('"').unwrap();
    format!("{}{}", &line[1..last], &line[last + 1..])
}

#[test]
fn codex_cmd_c_命令列_經過_cmd_的去引號規則後沒被拆錯() {
    let codex = |path: &str| -> Vec<String> { ["cmd.exe", "/c", path, "-c", "check_for_update_on_startup=false", "-s", "workspace-write", "-a", "on-request", "resume", "小乙"].iter().map(|s| s.to_string()).collect() };
    for path in [r"C:\Users\牧 陽\AppData\Roaming\npm\codex.cmd", r"C:\Program Files (x86)\nodejs\codex.cmd", r"C:\npm\codex.cmd"] {
        let line = mux_cmdline(&codex(path));
        let after_c = line.strip_prefix("/e:ON /v:OFF /d /c ").unwrap();
        let eff = cmd_c_effective(after_c);
        let want = format!("\"{path}\" -c \"check_for_update_on_startup=false\" -s workspace-write -a on-request resume 小乙");
        assert_eq!(eff, want, "cmd 實際執行的字串：{line}");
    }
    assert_eq!(mux_cmdline(&["claude.exe".to_string(), "-n".into(), "a b".into()]), "-n \"a b\"");
    assert_eq!(mux_cmdline(&["cmd.exe".to_string(), "/c".into()]), "/c");
}

#[test]
fn 包裝腳本用_processstartinfo_不用_呼叫運算子() {
    let argv: Vec<String> = ["C:\\Users\\牧’陽\\claude.exe", "-n", "小 乙", ""].iter().map(|s| s.to_string()).collect();
    let w = mux_wrapped_argv(&argv, "abc", None);
    let enc = &w[w.iter().position(|a| a == "-EncodedCommand").unwrap() + 1];
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
    let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let script = String::from_utf16(&u).unwrap();
    assert!(script.contains("New-Object Diagnostics.ProcessStartInfo 'C:\\Users\\牧’’陽\\claude.exe', '-n \"小 乙\" \"\"'"), "{script}");
    assert!(script.contains("UseShellExecute = $false") && script.contains("WaitForExit()") && script.contains("$p.ExitCode"));
    assert!(!script.contains("& '"), "不用 & 呼叫：{script}");
    assert!(script.contains("[asn-exit abc '"));
}

#[test]
fn 單引號加倍_其他字元照原樣() {
    assert_eq!(ps_quote("a b"), "'a b'");
    assert_eq!(ps_quote("it's"), "'it''s'");
    assert_eq!(ps_quote("$x `y \"z\""), "'$x `y \"z\"'");
}

#[test]
fn 長路徑前綴被去掉() {
    assert_eq!(strip_verbatim_prefix(r"\\?\C:\Users\a b"), r"C:\Users\a b");
    assert_eq!(strip_verbatim_prefix(r"\\?\UNC\srv\share"), r"\\srv\share");
    assert_eq!(strip_verbatim_prefix(r"C:\x"), r"C:\x");
}

#[test]
fn 視窗腳本_路徑有空白_名字有中文() {
    let args: Vec<String> = ["--dangerously-skip-permissions", "-n", "擁有者-1", "--remote-control", "擁有者-1"].iter().map(|s| s.to_string()).collect();
    let sc = build_window_script("擁有者-1", r"C:\Program Files\Claude Code\claude.exe", &args);
    assert!(sc.contains(r"ProcessStartInfo 'C:\Program Files\Claude Code\claude.exe', '--dangerously-skip-permissions -n 擁有者-1 --remote-control 擁有者-1'"));
    assert!(sc.contains("WindowTitle = '擁有者-1'"));
    assert!(sc.contains("程式已結束"));
    let reset = sc.find("?1003l").expect("結束後關掉滑鼠追蹤");
    assert!(reset < sc.find("程式已結束").unwrap(), "先還原終端機，再印結束訊息");
    assert!(sc.contains("'?1006l'") && sc.contains("'?1015l'") && sc.contains("'?1004l'"), "滑鼠座標格式與焦點事件也關掉");
}

#[test]
fn 視窗腳本_先設環境變數再跑指令_單引號加倍() {
    let env = vec![("ASN_PI_NAME".to_string(), "小皮's".to_string()), ("bad name".to_string(), "x".to_string())];
    let sc = build_window_script_env("T", "no-such-pi", &["-e".to_string(), "C:/a b/index.ts".to_string()], &env);
    let set = sc.find("$env:ASN_PI_NAME = '小皮''s'").expect("有設名字");
    let call = sc.find("& 'no-such-pi' '-e' 'C:/a b/index.ts'").expect("有跑指令");
    assert!(set < call, "環境變數要在指令之前");
    assert!(!sc.contains("bad name"), "不合法的變數名丟掉");
    assert_eq!(build_window_script("T", "pi", &[]), build_window_script_env("T", "pi", &[], &[]), "沒有額外環境時和舊行為一樣");
    assert!(!build_window_script("T", "claude", &[]).contains("$env:"), "其他引擎的腳本不含任何環境設定");
}

#[test]
fn 外層參數有_noexit_且編碼可還原() {
    let args = vec!["-n".to_string(), "測 試".to_string()];
    let a = window_launcher_args("測 試", "no-such-claude", &args);
    assert!(a.contains("-NoExit"));
    let enc = a.rsplit(' ').next().unwrap();
    assert!(decode(enc).contains("& 'no-such-claude' '-n' '測 試'"));
}

#[test]
fn 啟動器輸出解析() {
    assert_eq!(parse_launcher_output("1234", "", true), Ok(1234));
    assert_eq!(parse_launcher_output(" 77\r\n", "", true), Ok(77));
    let e = parse_launcher_output("", "找不到檔案", false).unwrap_err();
    assert!(e.contains("開不起來") && e.contains("找不到檔案"));
    assert_eq!(parse_launcher_output("", "", true).unwrap_err(), "Start-Process 沒有回傳 PID");
    assert!(parse_launcher_output("oops", "", true).unwrap_err().contains("oops"));
}

const NONCE: &str = "n0nce";

/// 腳本裡有寫結束標記的那一行，而且在「印程式已結束」之前、跑指令之後；不給標記時和舊腳本逐字相同
#[test]
fn 視窗腳本_結束時寫標記檔_不給標記就和舊的一樣() {
    let args = vec!["resume".to_string(), "測試名".to_string()];
    let plain = build_window_script_env("測試名", "no-such-codex", &args, &[]);
    let marker = std::path::PathBuf::from(r"C:\Temp\asn-exit-n0nce.txt");
    let sc = build_window_script_marked("測試名", "no-such-codex", &args, &[], Some((&marker, NONCE)));
    let call = sc.find("& 'no-such-codex' 'resume' '測試名'").expect("有跑指令");
    let write = sc.find(r"[IO.File]::WriteAllText('C:\Temp\asn-exit-n0nce.txt', ('[asn-exit n0nce ' + $code + ']'))").expect("有寫標記");
    assert!(call < write && write < sc.find("程式已結束").unwrap(), "先跑指令、再寫標記、最後才印結束訊息");
    assert_eq!(build_window_script_marked("測試名", "no-such-codex", &args, &[], None), plain);
    assert!(!plain.contains("asn-exit"), "不給標記就不寫");
    let evil = build_window_script_marked("t", "x", &[], &[], Some((&marker, "a'b; c")));
    assert!(evil.contains("[asn-exit abc ") && !evil.contains("a'b"), "{evil}");
}

/// 假時鐘、假檔案：標記檔第 3 輪才出現
fn run_watch(appears_at: Option<usize>, text: &str, started_at: Option<usize>) -> (Option<i32>, usize) {
    let polls = std::cell::Cell::new(0usize);
    let sleeps = std::cell::Cell::new(0usize);
    let r = watch_console_exit(
        NONCE,
        &|_| {
            sleeps.set(sleeps.get() + 1);
            polls.set(polls.get() + 1);
        },
        &|| appears_at.filter(|n| polls.get() >= *n).map(|_| text.to_string()),
        &|| started_at.is_some_and(|n| polls.get() >= n),
    );
    (r, sleeps.get())
}

#[test]
fn 退路主控台_標記出現就回結束碼_沒出現等滿_起來了就提早放行() {
    assert_eq!(run_watch(Some(3), "[asn-exit n0nce 1]", None), (Some(1), 3), "第 3 輪看到標記");
    assert_eq!(run_watch(Some(1), "\n[asn-exit n0nce -1073741510]", None), (Some(-1_073_741_510), 1));
    assert_eq!(run_watch(None, "", None), (None, 10), "一直沒標記：等滿 5 秒（10 輪）才算開著");
    assert_eq!(run_watch(None, "", Some(1)), (None, 1), "工作階段記錄出現了：提早放行");
    assert_eq!(run_watch(Some(2), "[asn-exit 別人的暗號 1]", None), (None, 10), "暗號不符不算");
    assert_eq!(run_watch(Some(2), "半截 [asn-exit n0nce ", None), (None, 10), "標記沒寫完不算");
}

/// 一開就結束：回白話的錯誤、不回開成功；log 記結束碼；畫面句沒有英文原文也沒有內部代號
#[test]
fn 退路主控台_一開就結束_回錯誤_不回開成功() {
    crate::launch::term::TEST_LOG.with(|l| l.borrow_mut().clear());
    let e = judge_console_open(Ok(4321), Some(1), "測試名").unwrap_err();
    assert_eq!(e, "測試名 一開就結束了（結束碼 1），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。");
    assert!(!e.contains(super::super::win_term::STARTED_BUT_FAILED) && !e.contains("沒能記下"), "不套那句講別件事的話：{e}");
    assert!(!e.contains("ERROR") && !e.contains("codex") && !e.contains("asn-exit"), "畫面不放原文與內部用語：{e}");
    let log = crate::launch::term::TEST_LOG.with(|l| l.borrow().join("\n"));
    assert!(log.contains("測試名") && log.contains("結束碼 1"), "log 記結束碼：{log}");
    // 正常開著：照樣開成功；開窗本身失敗：原樣回原本的錯
    assert_eq!(judge_console_open(Ok(4321), None, "測試名"), Ok(4321));
    assert_eq!(judge_console_open(Err("開不起來：x".into()), Some(1), "測試名"), Err("開不起來：x".to_string()));
}

#[test]
fn 清舊標記檔_舊的刪_新的留_別的檔名不碰() {
    let dir = tempfile::tempdir().unwrap();
    let old_name = format!("asn-exit-{}.txt", "a".repeat(32));
    let new_name = format!("asn-exit-{}.txt", "0123456789abcdef".repeat(2));
    let others = [format!("asn-exit-{}.log", "a".repeat(32)), "asn-exit-n0nce.txt".to_string(), format!("asn-exit-{}.txt", "C".repeat(32)), format!("x-asn-exit-{}.txt", "a".repeat(32)), "別人的.txt".to_string()];
    let now = std::time::SystemTime::now();
    let write = |file: &str, age: std::time::Duration| {
        let f = std::fs::File::create(dir.path().join(file)).unwrap();
        f.set_modified(now - age).unwrap();
    };
    let day = std::time::Duration::from_secs(24 * 3600);
    write(&old_name, day * 3);
    write(&new_name, std::time::Duration::from_secs(60));
    for o in &others {
        write(o, day * 30);
    }
    std::fs::create_dir(dir.path().join(format!("asn-exit-{}.txt", "b".repeat(32)))).unwrap();
    let (n, failed) = sweep_old_exit_markers(dir.path(), now, EXIT_MARKER_MAX_AGE);
    assert_eq!((n, failed.len()), (1, 0), "{failed:?}");
    assert!(!dir.path().join(&old_name).exists(), "超過 1 天的刪掉");
    assert!(dir.path().join(&new_name).exists(), "新的留著");
    for o in &others {
        assert!(dir.path().join(o).exists(), "別的檔名不碰：{o}");
    }
    assert!(dir.path().join(format!("asn-exit-{}.txt", "b".repeat(32))).is_dir(), "同名的資料夾也不碰");
    assert_eq!(sweep_old_exit_markers(Path::new("Z:/ASN-不存在-xyz"), now, EXIT_MARKER_MAX_AGE), (0, vec![]), "目錄讀不到就略過");
}

/// 守門：真的開窗的函式有接上偵測（拿掉偵測，上面兩個純函式測試還綠，所以另外守這條接線）
#[test]
fn 守門_退路主控台開窗後有盯結束標記() {
    let body = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs"));
    let console = body.split("fn start_console_window_windows(").nth(1).unwrap().split("fn judge_console_open(").next().unwrap();
    assert!(console.contains("window_launcher_args_marked(title, command, args, env, Some("), "視窗腳本要帶結束標記");
    assert!(console.contains("watch_console_exit(") && console.contains("judge_console_open(r, code, title)"), "開窗後要盯標記，並用同一個判斷回結果");
    assert!(console.contains("sweep_old_exit_markers(&std::env::temp_dir()"), "開窗前要清舊的標記檔");
}

/// 真機手動測試：用 cmd /k 走同一條啟動路徑，確認有回傳 PID、視窗留著（3 秒後仍活著），最後只關自己開的那一棵。
/// 執行：cargo test --manifest-path src-tauri/Cargo.toml -- --ignored 真機_視窗會留著 --nocapture
#[cfg(windows)]
#[test]
#[ignore]
fn 真機_視窗會留著() {
    let dir = std::env::temp_dir();
    let pid = start_console_window_windows("ASN 測試", "cmd.exe", &["/k".into(), "echo ASN 測試".into()], &dir, false, &[]).unwrap();
    println!("ASN_TEST_PID={pid}");
    std::thread::sleep(std::time::Duration::from_secs(3));
    let list = Command::new("tasklist").no_window().args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().unwrap();
    let alive = String::from_utf8_lossy(&list.stdout).contains(&pid.to_string());
    let _ = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).output();
    assert!(alive, "指令結束後外層視窗應該還在（-NoExit）");
}

/// 回歸：舊版 Start-Process 失敗時結束碼 0、stdout 空白，錯誤原文被吞掉。現在要回傳帶原文的錯誤。
#[cfg(windows)]
#[test]
fn 啟動失敗_錯誤原文會被帶出來() {
    let bad = Path::new(r"C:\ASN-不存在的資料夾-xyz");
    let e = start_console_window_windows("t", "cmd.exe", &[], bad, true, &[]).unwrap_err();
    assert!(e.starts_with("開不起來"), "{e}");
    assert!(e.len() > "開不起來：".len(), "{e}");
}
