use super::*;

fn p(pid: u32, ppid: u32, exe: &str, cmd: &str) -> ProcInfo {
    ProcInfo { pid, ppid, exe: exe.into(), cmdline: cmd.split_whitespace().map(String::from).collect(), start_secs: None, light: false }
}

#[test]
fn 已登記成可收信視窗的_pi_不再列成僅顯示條目_包裝程序也排除_其他照列() {
    let t = vec![
        p(10, 1, "pi.exe", "pi --provider minimax"),
        p(11, 10, "node.exe", "node C:/n/pi-coding-agent/dist/cli.js --provider minimax"),
        p(20, 1, "node.exe", "node C:/n/pi-coding-agent/dist/cli.js -m other"),
        p(30, 1, "codex.exe", "codex exec x"),
    ];
    let base = scan(&t, 999);
    assert_eq!(base.iter().map(|a| a.pid).collect::<Vec<_>>(), vec![30, 10, 20], "沒排除時 pi 都列");
    let out = scan_excluding(&t, 999, &[11]);
    assert_eq!(out.iter().map(|a| a.pid).collect::<Vec<_>>(), vec![30, 20], "登記的 node 子程序與它的 pi 包裝都排除");
    let out = scan_excluding(&t, 999, &[20]);
    assert_eq!(out.iter().map(|a| a.pid).collect::<Vec<_>>(), vec![30, 10]);
    assert_eq!(scan_excluding(&t, 999, &[12345]).len(), 3, "不認得的 pid 不影響");
}

#[test]
fn 找出_claude_p_pi_codex_gemini_含_minimax_的名稱格式() {
    let t = vec![
        p(10, 1, "bash", "bash"),
        p(11, 10, "claude.exe", "claude.exe -p 做事 --model MiniMax-M2"),
        p(12, 10, "node.exe", "node C:/x/node_modules/@mariozechner/pi-coding-agent/dist/cli.js --provider minimax"),
        p(13, 10, "pi", "pi --model glm-4.6"),
        p(14, 10, "codex", "codex exec fix"),
        p(15, 10, "node", "node /usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js"),
        p(16, 10, "agy", "agy"),
    ];
    let r = scan(&t, 999);
    let names: Vec<String> = r.iter().map(|a| a.name()).collect();
    assert_eq!(names, vec!["claude · MiniMax #11（背景）", "codex #14（背景）", "gemini #15（前景）", "gemini #16（前景）", "pi · MiniMax #12（前景）", "pi · glm 4.6 #13（前景）"]);
    assert_eq!(r[0].model.as_deref(), Some("minimax m2"));
    let j = r[0].to_json();
    assert_eq!(j["receivable"], json!(false));
    assert_eq!(j["kind"], json!("process"));
    assert_eq!(j["engine"], json!("claude"));
}

#[test]
fn 排除互動式_claude_版本與子指令_橋自己的後代_同引擎父子重複() {
    let t = vec![
        p(1, 0, "init", "init"),
        p(20, 1, "claude", "claude"),
        p(21, 1, "claude", "claude --version"),
        p(22, 1, "claude", "claude mcp list"),
        p(23, 1, "pi", "pi --help"),
        p(30, 1, "asn-bridge", "asn-bridge run"),
        p(31, 30, "claude", "claude -p hi"),
        p(32, 31, "claude", "claude -p nested"),
        p(40, 1, "pi", "pi"),
        p(41, 40, "node", "node /a/pi-coding-agent/cli.js"),
        p(50, 1, "node", "node server.js"),
    ];
    let r = scan(&t, 30);
    assert_eq!(r.iter().map(|a| a.pid).collect::<Vec<_>>(), vec![40]);
}

#[test]
fn 模型只來自命令列_髒值與金鑰樣式不收() {
    let a = |s: &str| s.split_whitespace().map(String::from).collect::<Vec<_>>();
    assert_eq!(model_of(&a("--model=minimax-m2")).1.as_deref(), Some("MiniMax"));
    assert_eq!(model_of(&a("-m gpt-5")), (Some("gpt 5".into()), Some("gpt 5".into())));
    // 有給值但不是已知命名：不送模型、簡稱一律「其他模型」，原值不留
    assert_eq!(model_of(&a("--model sk-ant=secret$value")), (None, Some(OTHER_MODEL_LABEL.into())));
    assert_eq!(model_of(&a("--model")), (None, None));
    assert_eq!(model_of(&a("--model --print")), (None, None));
    assert_eq!(model_of(&a("run")), (None, None));
}

#[test]
fn 已知模型照常顯示_像金鑰的值不送() {
    let a = |s: &str| s.split_whitespace().map(String::from).collect::<Vec<_>>();
    for (m, want) in [
        ("claude-opus-4", "claude opus 4"),
        ("claude-opus-4-5", "claude opus 4.5"),
        ("claude-3-5-sonnet-20241022", "claude 3.5 sonnet"),
        ("anthropic/claude-opus-4", "claude opus 4"),
        ("Sonnet", "claude sonnet"),
        ("gpt-5", "gpt 5"),
        ("gpt5", "gpt 5"),
        ("gpt-5-codex", "gpt 5 codex"),
        ("o1", "o1"),
        ("o3", "o3"),
        ("o4-mini", "o4 mini"),
        ("codex-mini", "codex mini"),
        ("MiniMax-M2", "minimax m2"),
        ("MiniMax-M3.1-Flash", "minimax m3.1 flash"),
        ("gemini-2.5-pro", "gemini 2.5 pro"),
        ("grok-4", "grok 4"),
        ("glm-4.6", "glm 4.6"),
        ("glm4.6", "glm 4.6"),
        ("deepseek-v3", "deepseek v3"),
        ("qwen3-coder", "qwen 3 coder"),
        ("kimi-k2", "kimi k2"),
    ] {
        let (model, label) = model_of(&a(&format!("--model {m}")));
        assert_eq!(model.as_deref(), Some(want), "{m}");
        assert!(label.is_some() && label.as_deref() != Some(OTHER_MODEL_LABEL), "{m}");
    }
    // 自訂部署名、帳號代號這類字丟掉，只留家族與已知的等級、版本
    assert_eq!(model_of(&a("--model gpt-4o-acme-prod")), (Some("gpt 4o".into()), Some("gpt 4o".into())));
    assert_eq!(model_of(&a("--model claude-acme7-opus")).0.as_deref(), Some("claude opus"));
    assert_eq!(model_of(&a("--provider google-vertex-acme")).1.as_deref(), Some("google"));
    for flags in ["--model gpt-4o-acme-prod", "--model claude-acme7-opus", "--provider google-vertex-acme"] {
        let t = vec![p(7, 1, "pi", &format!("pi {flags}"))];
        let r = scan(&t, 999);
        let all = format!("{:?}{}{}", r, r[0].name(), r[0].to_json());
        assert!(!all.contains("acme"), "{all}");
    }
    assert_eq!(model_of(&a("--model MiniMax-M2")).1.as_deref(), Some("MiniMax"));
    assert_eq!(model_of(&a("--provider openai --model gpt-5")), (Some("gpt 5".into()), Some("openai".into())));
    assert_eq!(model_of(&a("--provider minimax-cn")).1.as_deref(), Some("MiniMax"));
    for secret in ["abcd1234efgh5678", "sk-abc123def456", "o3abc123def456", "gptabc123", "xxminimaxk3y", "k3y/xxminimax", "minimaxk3y", "20250514"] {
        for flags in [format!("--model {secret}"), format!("-m {secret}"), format!("--provider {secret}"), format!("--model={secret}")] {
            let (model, label) = model_of(&a(&flags));
            assert_eq!(model, None, "{flags}");
            assert_eq!(label.as_deref(), Some(OTHER_MODEL_LABEL), "{flags}");
        }
        let t = vec![p(7, 1, "pi", &format!("pi --model {secret} --provider {secret}"))];
        let r = scan(&t, 999);
        let all = format!("{:?}{}{}", r, r[0].name(), r[0].to_json());
        assert!(!all.contains(secret), "{all}");
        assert_eq!(r[0].name(), format!("pi · {OTHER_MODEL_LABEL} #7（前景）"));
        assert!(r[0].to_json().get("model").is_none());
    }
    // 供應商未知但模型已知：簡稱用模型；兩個都不認得才是其他模型
    assert_eq!(model_of(&a("--provider abcd1234efgh5678 --model gpt-5")), (Some("gpt 5".into()), Some("gpt 5".into())));
}

#[test]
fn 已在名單上的視窗不重複列出() {
    use crate::bridge::roster::Window;
    let roster = vec![Window::claude("T-甲", Some("idle".into()), "", 20, 0, None), Window::claude("T-乙", None, "", 0, 0, None)];
    let reg = registered_pids(&roster);
    assert_eq!(reg, vec![20], "沒有 pid 的視窗不算");
    let t = vec![p(1, 0, "init", "init"), p(20, 1, "claude", "claude -p hi"), p(22, 1, "claude", "claude -p other")];
    assert_eq!(scan_excluding(&t, 999, &reg).iter().map(|a| a.pid).collect::<Vec<_>>(), vec![22], "已登記的程序不列");
}

#[test]
fn 名單條目不干擾視窗_名字不同且不可收信() {
    let w = crate::bridge::roster::Window::claude("T-甲", Some("idle".into()), "", 1, 0, None);
    let procs = scan(&[p(7, 1, "pi", "pi --provider MiniMax")], 999);
    let b = crate::bridge::roster::roster_body_with_procs(&[w.clone()], None, Value::Null, &procs);
    let agents = b["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 2);
    assert_eq!(agents[0], json!({"name":"T-甲","status":"idle","cwd_label":"","engine":"claude","state_source":"claude-session"}));
    assert_eq!(agents[1]["name"], json!("pi · MiniMax #7（前景）"));
    assert_eq!(agents[1]["receivable"], json!(false));
    assert_eq!(crate::bridge::roster::roster_body(&[w], None, Value::Null)["agents"].as_array().unwrap().len(), 1);
}

#[test]
fn 上限() {
    let t: Vec<ProcInfo> = (100..300).map(|i| p(i, 1, "pi", "pi")).collect();
    assert_eq!(scan(&t, 999).len(), MAX_AGENTS);
}

#[cfg(windows)]
#[test]
fn windows_命令列切字() {
    assert_eq!(imp::split_cmdline("\"C:\\a b\\claude.exe\" -p \"hi there\" --model x"), vec!["C:\\a b\\claude.exe", "-p", "hi there", "--model", "x"]);
}

#[cfg(all(windows, target_pointer_width = "64"))]
#[test]
fn windows_讀得到自己的命令列() {
    let c = imp::read_cmdline(std::process::id()).expect("應讀得到自己的命令列");
    let first = imp::split_cmdline(&c).into_iter().next().unwrap().to_lowercase();
    let me = std::env::current_exe().unwrap().file_name().unwrap().to_string_lossy().to_lowercase();
    assert!(first.ends_with(&me) || first.contains(me.trim_end_matches(".exe")), "{first}");
}

#[test]
fn 真實掃描至少讀得到自己() {
    let t = system_table();
    assert!(t.iter().any(|x| x.pid == std::process::id()));
}

#[test]
fn mcode_1918_認得它自己的程式_背景的_acp_不算前景視窗() {
    let run = |cmd: &[&str]| {
        let v: Vec<String> = cmd.iter().map(|s| s.to_string()).collect();
        interactive_run(&ProcInfo { pid: 1, ppid: 0, exe: v[0].clone(), cmdline: v, start_secs: None, light: false }).map(|(e, _)| e)
    };
    let script = "/usr/lib/node_modules/@minimax-ai/code/cli.js";
    assert_eq!((run(&["mcode"]), run(&["node", script])), (Some("minimax"), Some("minimax")));
    assert_eq!((run(&["mcode", "acp"]), run(&["node", script, "acp"]), run(&["mcode", "login"])), (None, None, None));
}

#[test]
fn dsh_1918_使用者自己開的列得進名單_沒有終端畫面的標背景() {
    let script = r"C:\Users\me\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js";
    let one = |cmd: &[&str]| {
        let v: Vec<String> = cmd.iter().map(|s| s.to_string()).collect();
        scan(&[ProcInfo { pid: 7, ppid: 1, exe: v[0].clone(), cmdline: v, start_secs: None, light: false }], 999).first().map(|a| a.name())
    };
    let back = Some("deepseek #7（背景）".to_string());
    for args in [&["web"][..], &["headless", "跑測試"], &["--profile", "web"], &["--profile=headless", "跑測試"], &["--profile", "acp"], &["sdk"], &["--profile=sdk-minimal"]] {
        assert_eq!(one(&[&["node.exe", script], args].concat()), back, "{args:?}");
    }
    assert_eq!(one(&["dsh", "tui"]), Some("deepseek #7（前景）".to_string()));
    assert_eq!((one(&["node.exe", script, "plugin", "--profile", "tui", "add", "x"]), one(&["node.exe", script, "--version"])), (None, None));
    assert_eq!(one(&["codex", "--profile", "web"]), Some("codex #7（前景）".to_string()));
}

#[test]
fn _3410_muse_自己在終端機開的列得進名單_型號只送認得的字_登入和問版本的不列() {
    let one = |cmd: &str| {
        let v: Vec<String> = cmd.split(' ').map(String::from).collect();
        scan(&[ProcInfo { pid: 7, ppid: 1, exe: v[0].clone(), cmdline: v, start_secs: None, light: false }], 999).first().map(|a| (a.engine.clone(), a.name()))
    };
    let seen = |line: &str| Some(("muse-code".to_string(), line.to_string()));
    assert_eq!(one("muse --model muse-spark-1.2-acme"), seen("muse · muse spark 1.2 #7（前景）"));
    assert_eq!((one("muse.exe exec fix"), one("/home/u/.local/bin/muse-bin-1.4.0 acp")), (seen("muse #7（背景）"), seen("muse #7（背景）")));
    assert_eq!((one("muse login"), one("muse --version"), one("musescore a.mscz")), (None, None, None));
    assert_eq!((one("python3 /home/u/muse.py"), one("node C:/tools/muse.mjs run")), (None, None), "剛好叫 muse 的腳本不是 Muse Code");
}

#[test]
fn _3410_muse_啟動程式和它叫起來的那一支_名單只列一位() {
    let light = |pid, ppid, exe: &str| ProcInfo { pid, ppid, exe: exe.into(), cmdline: vec![], start_secs: None, light: true };
    let r = scan(&[light(7, 1, "muse"), light(8, 7, "muse-bin-1.4.0")], 999);
    assert_eq!(r.iter().map(|a| (a.pid, a.name())).collect::<Vec<_>>(), [(7, "muse #7".to_string())]);
}

#[test]
fn _9545_套件裡的腳本和同名腳本都認得_grok_只問一次的算背景() {
    let one = |line: &str| {
        let v: Vec<String> = line.split(' ').map(String::from).collect();
        engine_of_process(&v[0], &v).map(|e| (e, runs_in_background(&v[0], &v)))
    };
    for (script, engine) in [
        ("@anthropic-ai/claude-code/cli.js", "claude"),
        ("@openai/codex/bin/start.js", "codex"),
        ("@minimax-ai/code/cli.js", "minimax"),
        ("@deepseek-ai/dsh/lib/bin.js", "deepseek"),
        ("@google/gemini-cli/dist/index.js", "gemini"),
        ("@earendil-works/pi-coding-agent/dist/cli.js", "pi"),
        ("@mariozechner/pi/cli.js", "pi"),
    ] {
        assert_eq!(one(&format!("node /usr/lib/node_modules/{script}")), Some((engine, false)), "{script}");
    }
    for (name, engine) in [("claude", "claude"), ("codex", "codex"), ("mcode", "minimax"), ("dsh", "deepseek"), ("gemini", "gemini"), ("agy", "gemini"), ("pi", "pi"), ("grok", "grok")] {
        assert_eq!(one(&format!("node /opt/tools/{name}.js")), Some((engine, false)), "{name}");
    }
    for asked_once in ["--single hi", "--prompt-file=ask.txt", "--prompt-json {}"] {
        assert_eq!((one(&format!("grok {asked_once}")), one(&format!("codex {asked_once}"))), (Some(("grok", true)), Some(("codex", false))), "{asked_once}");
    }
}
