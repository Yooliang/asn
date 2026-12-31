use super::*;
use serde_json::json;

#[test]
fn 網路斷線判斷_只認明確的網路字眼_登入額度不算() {
    assert!(is_network_error(r#"API error (attempt 1): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": read tcp 192.168.0.101:57534->172.217.113.4:443: wsarecv: A connection attempt failed"#));
    assert!(is_network_error("read tcp 1.2.3.4:5->6.7.8.9:443: wsarecv: An existing connection was forcibly closed by the remote host."));
    assert!(is_network_error("dial tcp: lookup example.com: no such host"));
    assert!(!is_network_error("UNAUTHENTICATED (code 401): Request had invalid authentication credentials"));
    assert!(!is_network_error("RESOURCE_EXHAUSTED: quota exceeded for this account"));
    assert!(!is_network_error("fatal: boom"));
    assert!(!is_network_error(""));
}

#[test]
fn guard_1685_上游5xx只認_括號code5xx_加_HTML_response_兩個特徵都有() {
    assert_eq!(upstream_5xx("API error (attempt 1): request failed (code 502): HTML response"), Some(502));
    assert_eq!(upstream_5xx("API error (attempt 3): request failed (code 503): html response"), Some(503));
    assert_eq!(upstream_5xx("request failed (code 502)"), None, "沒有 HTML response");
    assert_eq!(upstream_5xx("HTML response (code 404)"), None, "不是 5xx");
    assert_eq!(upstream_5xx("內容提到 502 與 HTML response"), None);
    assert_eq!(upstream_5xx("UNAUTHENTICATED (code 401): HTML response"), None);
    assert_eq!(upstream_5xx(""), None);
    assert!(!is_network_error("API error (attempt 1): request failed (code 502): HTML response"), "502 不是網路斷線，兩種各自判斷");
}

#[test]
fn 類別對照() {
    assert_eq!(category_of_acp_kind("edit"), "write");
    assert_eq!(category_of_acp_kind("Search"), "read");
    assert_eq!(category_of_acp_kind("fetch"), "network");
    assert_eq!(category_of_acp_kind("xyz"), "other");
    assert_eq!(category_of_agy_tool("write_to_file"), "write");
    assert_eq!(category_of_agy_tool("run_command"), "execute");
    assert_eq!(category_of_agy_tool("browser_click"), "network");
    assert_eq!(category_of_agy_tool("totally_new_tool"), "execute", "沒登記又推不出類別：照執行類處理");
    assert_eq!(category_of_agy_tool(""), "execute");
    assert_eq!(category_of_agy_tool("make_patch_x"), "write");
}

#[test]
fn agy_工具分類_實機看到的名字與登記表() {
    for (n, c) in [
        ("read_file", "read"),
        ("write_file", "write"),
        ("edit_file", "write"),
        ("run_command", "execute"),
        ("run_workflow", "execute"),
        ("swarm", "execute"),
        ("invoke_subagent", "execute"),
        ("define_subagent", "execute"),
        ("manage_subagents", "execute"),
        ("send_message", "execute"),
        ("schedule", "execute"),
        ("search_web", "network"),
        ("generate_image", "network"),
        ("call_mcp_tool", "execute"),
        ("delete_knowledge", "write"),
        ("manage_task", "internal"),
        ("update_steps", "internal"),
        ("ask_question", "internal"),
        ("READ_FILE", "read"),
    ] {
        assert_eq!(category_of_agy_tool(n), c, "{n}");
        assert!(is_registered_agy_tool(n), "{n} 要在登記表裡");
    }
    for n in ["totally_new_tool", "", "make_patch_x", "browser_click"] {
        assert!(!is_registered_agy_tool(n), "{n:?} 沒登記");
    }
}

#[test]
fn 敏感讀取_決定_讀取不看白名單資料夾_只擋敏感位置() {
    let d = tempfile::tempdir().unwrap();
    let (home, work) = (d.path().join("home"), d.path().join("work"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&work).unwrap();
    let (mut p, _) = normalize_permissions(None, &work);
    p.sensitive = Some(Arc::new(SensitiveRoots::build(&[home.clone()], &[])));
    let rd = |path: &Path| Req { category: "read".into(), paths: vec![s(path)], ..Default::default() };
    // 資料夾外的一般檔可以讀，寫入範圍不變
    assert_eq!(decide(&p, &rd(&home.join("Desktop").join("a.txt")), &work).0, Verdict::Allow);
    assert_eq!(decide(&p, &rd(&d.path().join("elsewhere.txt")), &work).0, Verdict::Allow);
    let wr = |path: &Path| Req { category: "write".into(), paths: vec![s(path)], ..Default::default() };
    assert_eq!(decide(&p, &wr(&home.join("Desktop").join("a.txt")), &work).0, Verdict::Deny);
    assert_eq!(decide(&p, &wr(&work.join("a.txt")), &work).0, Verdict::Allow);
    // 敏感位置擋，原因不含內部代號
    let (v, why) = decide(&p, &rd(&home.join(".ssh").join("id")), &work);
    assert_eq!(v, Verdict::Deny);
    assert!(why.contains("不能讀"), "{why}");
    // 多個路徑只要一個敏感就擋
    let mut two = rd(&work.join("a.txt"));
    two.paths.push(s(&home.join(".aws").join("credentials")));
    assert_eq!(decide(&p, &two, &work).0, Verdict::Deny);
    // 沒帶路徑：照規則放行，原因講明沒有可辨識的路徑
    let none = Req { category: "read".into(), ..Default::default() };
    let (v, why) = decide(&p, &none, &work);
    assert_eq!(v, Verdict::Allow);
    assert!(why.contains(NO_READ_PATH_NOTE), "{why}");
    // 遞迴搜尋對上層資料夾要擋，列舉放行
    let mut up = rd(&home);
    up.read_tool = ReadTool::Recursive;
    assert_eq!(decide(&p, &up, &work).0, Verdict::Deny);
    up.read_tool = ReadTool::List;
    assert_eq!(decide(&p, &up, &work).0, Verdict::Allow);
    // 讀取規則本身仍照政策（deny 就是 deny）
    let (mut p2, _) = normalize_permissions(Some(&json!({"read": "deny"})), &work);
    p2.sensitive = p.sensitive.clone();
    assert_eq!(decide(&p2, &rd(&work.join("a.txt")), &work).0, Verdict::Deny);
}

#[test]
fn 敏感讀取_非讀寫類工具的參數路徑也判定() {
    let d = tempfile::tempdir().unwrap();
    let (home, work) = (d.path().join("home"), d.path().join("work"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&work).unwrap();
    let (mut p, _) = normalize_permissions(None, &work);
    p.sensitive = Some(Arc::new(SensitiveRoots::build(&[home.clone()], &[])));
    let ssh = s(&home.join(".ssh").join("id"));
    let ok = s(&work.join("a.txt"));
    let url = |x: &str| {
        let x = x.replace('\\', "/");
        if x.starts_with('/') { format!("file://{x}") } else { format!("file:///{x}") }
    };
    let agy = |tool: &str, params: Value| decide(&p, &describe_agy_tool(tool, Some(&params)), &work).0;
    // 沒登記的工具、會呼叫外部工具的工具：參數裡的路徑照讀取判定（包含巢狀）
    assert_eq!(agy("mystery_tool", json!({"path": ssh})), Verdict::Deny);
    assert_eq!(agy("mystery_tool", json!({"path": ok})), Verdict::Allow);
    assert_eq!(agy("call_mcp_tool", json!({"arguments": {"files": [ok, ssh]}})), Verdict::Deny);
    // 網路類工具收到本機檔案網址，也當讀取路徑；一般網址不受影響
    assert_eq!(agy("read_url_content", json!({"Url": url(&ssh)})), Verdict::Deny);
    assert_eq!(agy("open_browser_url", json!({"Url": url(&ssh)})), Verdict::Deny);
    assert_eq!(agy("read_url_content", json!({"Url": "https://example.com/a/b?c=1"})), Verdict::Allow);
    assert_eq!(agy("read_url_content", json!({"Url": url(&ok)})), Verdict::Allow);
    // 指令欄位是整段命令，不當路徑；登記過的純狀態更新不掃
    assert_eq!(agy("run_command", json!({"CommandLine": format!("Get-ChildItem '{ssh}'")})), Verdict::Allow);
    assert_eq!(agy("update_steps", json!({"steps": [{"status": "done", "title": ssh}]})), Verdict::Allow);
    // 但指令工具的路徑類欄位照判
    assert_eq!(agy("run_command", json!({"CommandLine": "dir", "Cwd": ssh})), Verdict::Deny);
    // 標準 ACP：執行與網路類的 rawInput 也一樣
    let acp = |kind: &str, raw: Value| decide(&p, &describe_acp_request(&json!({"toolCall": {"kind": kind, "rawInput": raw}})), &work).0;
    assert_eq!(acp("execute", json!({"command": "ls", "cwd": ssh})), Verdict::Deny);
    assert_eq!(acp("fetch", json!({"url": url(&ssh)})), Verdict::Deny);
    assert_eq!(acp("fetch", json!({"url": "https://example.com/a"})), Verdict::Allow);
    assert_eq!(acp("execute", json!({"command": format!("cat {ssh}")})), Verdict::Allow);
    // 讀取、寫入類的 paths 不另外掃：scan_paths 只給其他類別
    assert!(describe_agy_tool("read_file", Some(&json!({"Path": ssh}))).scan_paths.is_empty());
    assert!(describe_agy_tool("write_file", Some(&json!({"TargetFile": ok}))).scan_paths.is_empty());
    // 參數本身是 JSON 字串：先解開
    let r = describe_agy_tool("read_file", Some(&Value::String(json!({"Path": ssh}).to_string())));
    assert_eq!(r.paths, vec![ssh.clone()]);
    assert_eq!(decide(&p, &r, &work).0, Verdict::Deny);
    // 沒帶路徑：原因裡記欄位名，不記值
    let none = describe_agy_tool("read_file", Some(&json!({"Weird": "no path here"})));
    let (v, why) = decide(&p, &none, &work);
    assert_eq!(v, Verdict::Allow);
    assert!(why.contains("Weird") && !why.contains("no path here"), "{why}");
}

#[test]
fn 敏感讀取_請求描述_取出所有像路徑的字串與讀取類別() {
    let g = describe_agy_tool("read_file", Some(&json!({"Path": "C:\\fake\\a.txt", "Extra": ["~/b.txt"]})));
    assert_eq!((g.category.as_str(), g.tool.as_str(), g.read_tool), ("read", "read_file", ReadTool::Single));
    assert!(g.paths.contains(&"C:\\fake\\a.txt".to_string()) && g.paths.contains(&"~/b.txt".to_string()), "{:?}", g.paths);
    assert_eq!(describe_agy_tool("grep_search", Some(&json!({"SearchPath": "/x"}))).read_tool, ReadTool::Recursive);
    assert_eq!(describe_agy_tool("list_dir", Some(&json!({"DirectoryPath": "/x"}))).read_tool, ReadTool::List);
    let w = describe_agy_tool("write_file", Some(&json!({"TargetFile": "/w/a", "Note": "/other/b"})));
    assert_eq!(w.paths, vec!["/w/a".to_string(), "/other/b".to_string()]);
    let a = describe_acp_request(&json!({"toolCall": {"kind": "search", "rawInput": {"roots": ["/a", "/b"], "pattern": "x"}}}));
    assert_eq!((a.category.as_str(), a.read_tool), ("read", ReadTool::Recursive));
    assert!(a.paths.contains(&"/a".to_string()) && a.paths.contains(&"/b".to_string()), "{:?}", a.paths);
    let e = describe_acp_request(&json!({"toolCall": {"kind": "edit", "rawInput": {"roots": ["/a"]}}}));
    assert_eq!(e.paths, vec!["/a".to_string()], "寫入類取路徑類欄位");
}

#[test]
fn 預設政策_開放_讀取不限資料夾_寫入限白名單() {
    let cwd = Path::new("/w/Gemini");
    let (p, warn) = normalize_permissions(None, cwd);
    assert!(warn.is_empty());
    let req = |c: &str, paths: &[&str]| Req { category: c.into(), paths: paths.iter().map(|s| s.to_string()).collect(), ..Default::default() };
    assert_eq!(decide(&p, &req("read", &["/w/Gemini/a.txt"]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("read", &["/etc/passwd"]), cwd).0, Verdict::Allow, "讀取不再受白名單資料夾限制");
    assert_eq!(decide(&p, &req("read", &["/w/Gemini/../x"]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("write", &["/w/Gemini/a.txt"]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("write", &["/etc/x"]), cwd).0, Verdict::Deny, "預設開放仍擋資料夾外的寫入");
    assert_eq!(decide(&p, &req("write", &["/w/Gemini/../x"]), cwd).0, Verdict::Deny);
    assert_eq!(decide(&p, &req("execute", &[]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("network", &[]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("internal", &[]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("other", &[]), cwd).0, Verdict::Deny);
}

#[test]
fn write_dirs_只收窄寫入_讀取不受影響() {
    let cwd = Path::new("/w/Review");
    let raw = json!({"write": "allow", "allow_dirs": ["/w/Review"], "write_dirs": ["/w/Review/_preview"]});
    let (p, warn) = normalize_permissions(Some(&raw), cwd);
    assert!(warn.is_empty());
    let req = |c: &str, paths: &[&str]| Req { category: c.into(), paths: paths.iter().map(|s| s.to_string()).collect(), ..Default::default() };
    assert_eq!(decide(&p, &req("write", &["/w/Review/_preview/a.html"]), cwd).0, Verdict::Allow);
    assert_eq!(decide(&p, &req("write", &["/w/Review/_patches/x.diff"]), cwd).0, Verdict::Deny, "_patches 不在可寫資料夾");
    assert_eq!(decide(&p, &req("write", &["/w/Review/_preview/../_patches/x"]), cwd).0, Verdict::Deny, ".. 逃出可寫資料夾");
    assert_eq!(decide(&p, &req("write", &["/w/Review/_preview/a", "/w/Review/b"]), cwd).0, Verdict::Deny, "多個路徑只要一個在外面就拒絕");
    assert_eq!(decide(&p, &req("read", &["/w/Review/_patches/x.diff"]), cwd).0, Verdict::Allow, "讀不受 write_dirs 影響");
    assert_eq!(decide(&p, &req("read", &["/etc/passwd"]), cwd).0, Verdict::Allow, "讀取不看 allow_dirs");
    // write_dirs 設在 allow_dirs 外面也寫不進去（兩層都要過）
    let raw2 = json!({"write": "allow", "allow_dirs": ["/w/Review"], "write_dirs": ["/elsewhere"]});
    let (p2, _) = normalize_permissions(Some(&raw2), cwd);
    assert_eq!(decide(&p2, &req("write", &["/elsewhere/x"]), cwd).0, Verdict::Deny);
    // 空陣列＝全部拒絕並提醒；壞型別＝忽略並提醒；沒設＝行為不變
    let (p3, w3) = normalize_permissions(Some(&json!({"write": "allow", "write_dirs": []})), cwd);
    assert_eq!(w3.len(), 1);
    assert_eq!(decide(&p3, &req("write", &["/w/Review/a"]), cwd).0, Verdict::Deny);
    let (p4, w4) = normalize_permissions(Some(&json!({"write": "allow", "write_dirs": "oops"})), cwd);
    assert_eq!(w4.len(), 1);
    assert_eq!(decide(&p4, &req("write", &["/w/Review/a"]), cwd).0, Verdict::Deny, "壞型別不能放大權限：寫入一律拒絕");
    // 有設 write_dirs 時，沒帶路徑的寫入不能跳過檢查
    assert_eq!(decide(&p, &req("write", &[]), cwd).0, Verdict::Deny);
    let (p5, _) = normalize_permissions(Some(&json!({"write": "allow"})), cwd);
    let keyed = Req { category: "write".into(), param_keys: vec!["blob".into()], ..Default::default() };
    let (v5, why5) = decide(&p5, &keyed, cwd);
    assert_eq!(v5, Verdict::Ask, "{why5}");
    assert_eq!(decide(&p5, &req("write", &[]), cwd).0, Verdict::Allow, "連欄位都沒有的請求（沒有東西可判）照規則");
    let (p6, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), cwd);
    assert_eq!(decide(&p6, &keyed, cwd).0, Verdict::Ask);
    for (rule, want) in [("ask", Verdict::Ask), ("deny", Verdict::Deny)] {
        let (p7, _) = normalize_permissions(Some(&json!({"write": rule})), cwd);
        assert_eq!(decide(&p7, &keyed, cwd).0, want, "{rule}");
    }
    let (p8, _) = normalize_permissions(Some(&json!({"write": "allow", "write_dirs": ["/w/Review"]})), cwd);
    assert_eq!(decide(&p8, &keyed, cwd).0, Verdict::Deny, "設了 write_dirs 照舊拒絕");
    assert_eq!(decide(&p5, &req("write", &[&format!("{}/a", cwd.display())]), cwd).0, Verdict::Allow, "有路徑且在白名單裡照常放行");
}

#[test]
fn 自訂政策_壞值被忽略並提醒() {
    let cwd = Path::new("/w/G");
    let raw = json!({"write": "ask", "execute": "maybe", "weird": 1, "allow_dirs": ["/w/G", "/shared"]});
    let (p, warn) = normalize_permissions(Some(&raw), cwd);
    assert_eq!(p.rule("write"), Verdict::Ask);
    assert_eq!(p.rule("execute"), Verdict::Allow);
    assert_eq!(warn.len(), 2);
    assert_eq!(decide(&p, &Req { category: "write".into(), paths: vec!["/shared/x".into()], ..Default::default() }, cwd).0, Verdict::Ask);
}

// 遮蔽規則的案例表格
#[test]
fn 遮蔽規則_共用表格() {
    let table: Value = serde_json::from_str(include_str!("../../../../../../shared/test-vectors/redact-cases.json")).unwrap();
    let cases = table["cases"].as_array().unwrap();
    assert!(cases.len() > 20);
    for c in cases {
        let input = c["in"].as_str().unwrap().replace("{M}", MASK);
        let want = c["out"].as_str().unwrap().replace("{M}", MASK);
        let name = c["name"].as_str().unwrap();
        assert_eq!(redact(&input), want, "{name}");
        assert_eq!(redact(&redact(&input)), want, "{name}（重複遮蔽不疊加）");
    }
}

#[test]
fn 遮蔽規則_超長字串() {
    let long = "x".repeat(100_000);
    assert_eq!(redact(&long), long);
    let mid = format!("{}sk-FAKExxxxxxxxxxxx{}", "ab ".repeat(5000), " cd".repeat(5000));
    assert_eq!(redact(&mid), format!("{}{MASK}{}", "ab ".repeat(5000), " cd".repeat(5000)));
}

#[test]
fn 顯示面_路徑裡的機密樣字串不進摘要與拒絕原因_判斷用的路徑維持原值() {
    let bad = "/other/sk-FAKExxxxxxxxxxxx/a.txt";
    let cwd = Path::new("/w/Review");
    let (p, _) = normalize_permissions(None, cwd);
    let d = describe_acp_request(&json!({"toolCall": {"kind": "edit", "locations": [{"path": bad}]}}));
    assert_eq!(d.paths, vec![bad.to_string()]);
    assert!(!d.summary.contains("FAKE"), "{}", d.summary);
    let g = describe_agy_tool("write_to_file", Some(&json!({"TargetFile": bad})));
    assert_eq!(g.paths, vec![bad.to_string()]);
    assert!(!g.summary.contains("FAKE"), "{}", g.summary);
    let (v, reason) = decide(&p, &d, cwd);
    assert_eq!(v, Verdict::Deny);
    assert!(!reason.contains("FAKE") && reason.contains(MASK), "{reason}");
    let rw = Req { category: "write".into(), paths: vec![bad.to_string()], ..Default::default() };
    let (p2, _) = normalize_permissions(Some(&json!({"allow_dirs": ["/other"], "write_dirs": ["/w/Review"]})), cwd);
    let (_, reason2) = decide(&p2, &rw, cwd);
    assert!(!reason2.contains("FAKE"), "{reason2}");
}

#[test]
fn 摘要不含機密_指令與路徑會截斷() {
    let r = describe_acp_request(&json!({"toolCall": {"kind": "execute", "rawInput": {"command": "curl -H 'Authorization: Bearer abc.def' https://x --token=sk-1234567890abcdef"}}}));
    assert_eq!(r.category, "execute");
    assert!(r.summary.starts_with("執行指令：指令："));
    assert!(!r.summary.contains("abc.def") && !r.summary.contains("sk-1234567890abcdef"), "{}", r.summary);
    let long = "a".repeat(500);
    let r = describe_acp_request(&json!({"toolCall": {"kind": "edit", "locations": [{"path": long}]}}));
    assert!(r.summary.chars().count() < 200);
    assert_eq!(r.category, "write");
    let r = describe_agy_tool("write_to_file", Some(&json!({"TargetFile": "/x/y.txt", "CodeContent": "z"})));
    assert_eq!(r.paths, vec!["/x/y.txt".to_string()]);
    assert!(redact("key AIzaSyA1234567890123456789012 ok").contains("［已遮蔽］"));
    assert_eq!(redact("password=hunter2 done"), "password=［已遮蔽］ done");
}

#[test]
fn 錯誤分類_登入_額度_其他() {
    assert_eq!(classify_failure("Authentication required"), Some("auth"));
    assert_eq!(classify_failure("please login first"), Some("auth"));
    assert_eq!(classify_failure("HTTP 401"), Some("auth"));
    assert_eq!(classify_failure("Quota exceeded for metric, check your plan and billing"), Some("quota"));
    assert_eq!(classify_failure("429 Too Many Requests"), Some("quota"));
    assert_eq!(classify_failure("額度用完了"), Some("quota"));
    assert_eq!(classify_failure("segfault at 0x4010"), None);
    assert_eq!(classify_failure("code 4012 happened"), None);
}

#[test]
fn _1918_經_pi_的_gemini_訂閱額度用完_金鑰或登入失效_都分得出來() {
    for text in ["You've reached your monthly Google AI Ultra allowance in third-party apps.", "Monthly Google AI Ultra allowance reached (resets in 3d). Use a Gemini API key until then.", "You've reached today's Gemini Helium limit."] {
        assert_eq!(classify_failure(text), Some("quota"), "{text}");
    }
    for text in ["API key not valid. Please pass a valid API key.", r#"{"reason":"API_KEY_INVALID"}"#, "Your Google AI Ultra plan sign-in is no longer valid. Please sign in again."] {
        assert_eq!(classify_failure(text), Some("auth"), "{text}");
    }
    assert_eq!(classify_failure("tool allowance list is empty"), None);
    assert_eq!(classify_failure("reached today's first milestone"), None);
}

#[test]
fn _1918_經_pi_的各家餘額不足算額度用完_key_無效算要登入() {
    for text in ["insufficient balance (1008)", "402 Insufficient Balance", r#"{"type":"insufficient_balance_error"}"#, "insufficient credit (2053)", "usage limit exceeded (2056)", "M Plan rate limit reached (2062)"] {
        assert_eq!(classify_failure(text), Some("quota"), "{text}");
    }
    for text in ["invalid API Key (2049)", r#"{"code":"invalid_api_key"}"#, "login fail: Please carry the API secret key (1004)"] {
        assert_eq!(classify_failure(text), Some("auth"), "{text}");
    }
    for text in ["insufficient permissions to read file", "invalid parameters (2013)", "input content flagged as sensitive (1026)"] {
        assert_eq!(classify_failure(text), None, "{text}");
    }
}

fn s(p: &Path) -> String {
    p.display().to_string()
}

#[test]
fn 對話編號空著或不像編號就不合法() {
    for bad in ["", "..", ".", "a/b", r"a\b", "a b", ".system_generated"] {
        assert!(!valid_conv_id(bad), "{bad}");
    }
    assert!(!valid_conv_id(&"a".repeat(101)));
    assert!(valid_conv_id("abc-1_2"));
    let h = Path::new("/u");
    assert_eq!(agy_brain(h), h.join(".gemini").join("antigravity-cli").join("brain"));
}

#[test]
fn agy_user_home_先看它環境的_userprofile_再看_home() {
    let e = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
    assert_eq!(agy_user_home(&e(&[("HOME", "/h"), ("UserProfile", "/p")])), PathBuf::from("/p"));
    assert_eq!(agy_user_home(&e(&[("HOME", "/h"), ("USERPROFILE", " ")])), PathBuf::from("/h"));
}

#[test]
fn inside_agy_conv_dir_任一段對話資料夾裡的檔放行_系統目錄_brain_本身_外面都不算() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    let c1 = brain.join("c1");
    // brain 還不存在：不放行
    assert!(!inside_agy_conv_dir(&[s(&c1.join("x.md"))], &brain, base));
    std::fs::create_dir_all(c1.join("scratch")).unwrap();
    std::fs::create_dir_all(c1.join(".system_generated")).unwrap();
    std::fs::create_dir_all(brain.join("c2")).unwrap();
    // 對話資料夾裡的檔、scratch 裡的檔、更深的檔
    assert!(inside_agy_conv_dir(&[s(&c1.join("x.md"))], &brain, base));
    assert!(inside_agy_conv_dir(&[s(&c1.join("scratch").join("a.md")), s(&c1.join("sub").join("b.md"))], &brain, base));
    // 別段對話（換班接手後改舊段寫的文件）；還沒建出來的編號也一樣
    assert!(inside_agy_conv_dir(&[s(&brain.join("c2").join("old.md"))], &brain, base));
    assert!(inside_agy_conv_dir(&[s(&brain.join("c3").join("new.md"))], &brain, base));
    assert!(!inside_agy_conv_dir(&[], &brain, base), "沒帶路徑不放行");
    assert!(!inside_agy_conv_dir(&[s(&brain.join("x.md"))], &brain, base), "直接寫在 brain 底下不算");
    assert!(!inside_agy_conv_dir(&[s(&brain)], &brain, base), "brain 本身不算");
    assert!(!inside_agy_conv_dir(&[s(&c1)], &brain, base), "對話資料夾本身不是裡面的檔");
    for sys in [".system_generated", ".SYSTEM_GENERATED", ".system_generated."] {
        assert!(!inside_agy_conv_dir(&[s(&c1.join(sys).join("x"))], &brain, base), "{sys}");
        assert!(!inside_agy_conv_dir(&[s(&brain.join("c2").join(sys).join("x"))], &brain, base), "別段的 {sys}");
    }
    assert!(!inside_agy_conv_dir(&[s(&c1.join("scratch").join("..").join(".system_generated").join("x"))], &brain, base), "用 .. 繞進去");
    assert!(!inside_agy_conv_dir(&[s(&brain.join("a b").join("x.md"))], &brain, base), "編號格式不對");
    assert!(!inside_agy_conv_dir(&[s(&d.path().join(".gemini").join("oauth_creds.json"))], &brain, base), "brain 以外的 .gemini");
    assert!(!inside_agy_conv_dir(&[s(&c1.join("a.md")), s(&d.path().join("x"))], &brain, base), "有一個在外面就不行");
    // 相對路徑以工作資料夾為準，不是 brain
    assert!(!inside_agy_conv_dir(&["a.md".into()], &brain, base));
}

#[cfg(windows)]
fn junction(link: &Path, target: &Path) {
    use crate::home::Ops;
    crate::home::RealOps.make_link(link, target).unwrap();
}

#[cfg(windows)]
#[test]
fn inside_agy_conv_dir_經過捷徑跳出去的不算_對話資料夾本身是捷徑也不算() {
    let d = tempfile::tempdir().unwrap();
    let out = d.path().join("elsewhere");
    std::fs::create_dir_all(&out).unwrap();
    let brain = agy_brain(d.path());
    let c1 = brain.join("c1");
    std::fs::create_dir_all(&c1).unwrap();
    junction(&c1.join("j"), &out);
    assert!(!inside_agy_conv_dir(&[s(&c1.join("j").join("x.txt"))], &brain, d.path()));
    std::fs::write(out.join("e.txt"), "x").unwrap();
    assert!(!inside_agy_conv_dir(&[s(&c1.join("j").join("e.txt"))], &brain, d.path()), "已經存在的檔也一樣");
    // 對話資料夾自己是 junction（指到別處）：不放行
    junction(&brain.join("c2"), &out);
    assert!(!inside_agy_conv_dir(&[s(&brain.join("c2").join("x.txt"))], &brain, d.path()));
    // 對話資料夾裡的 junction 指進別段的 .system_generated：也不放行
    std::fs::create_dir_all(brain.join("c3").join(".system_generated")).unwrap();
    junction(&c1.join("k"), &brain.join("c3").join(".system_generated"));
    assert!(!inside_agy_conv_dir(&[s(&c1.join("k").join("x.txt"))], &brain, d.path()));
    // 對照：正常的對話資料夾放行（證明上面不是因為別的原因失敗）
    assert!(inside_agy_conv_dir(&[s(&c1.join("x.txt"))], &brain, d.path()));
}

#[test]
fn sensitive_write_使用者資料夾底下放登入資料的地方() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path();
    let w = h.join("work");
    for p in [h.join(".gemini").join("oauth_creds.json"), h.join(".gemini").join("antigravity-cli").join("brain").join("c1").join(".system_generated").join("x"), h.join(".ssh").join("id"), h.join(".asn")] {
        assert!(sensitive_write(&[s(&p)], h, &w, None), "{}", p.display());
    }
    assert!(sensitive_write(&["../.claude/x".into()], h, &w, None), "相對路徑解開後也算");
    for p in [w.join("a.txt"), h.join("Desktop").join("a.txt"), h.join(".geminiX").join("a")] {
        assert!(!sensitive_write(&[s(&p)], h, &w, None), "{}", p.display());
    }
}

#[cfg(windows)]
#[test]
fn sensitive_write_經過捷徑指進去的也算() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path();
    std::fs::create_dir_all(h.join(".gemini")).unwrap();
    junction(&h.join("innocent"), &h.join(".gemini"));
    assert!(sensitive_write(&[s(&h.join("innocent").join("x.json"))], h, h, None));
}
