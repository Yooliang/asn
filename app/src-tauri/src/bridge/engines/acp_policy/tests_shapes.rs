use super::*;
use serde_json::json;

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn acp(kind: &str, raw: Value) -> Req {
    describe_acp_request(&json!({"toolCall": {"kind": kind, "rawInput": raw}}))
}

#[test]
fn 寫入請求形狀_路徑類欄位都取得到() {
    assert_eq!(acp("edit", json!({"path": "/w/a"})).paths, ["/w/a"]);
    assert_eq!(acp("edit", json!({"target_file": "/w/a", "content": "x"})).paths, ["/w/a"]);
    assert_eq!(acp("edit", json!({"edits": [{"path": "/w/a"}, {"path": "/w/b"}]})).paths, ["/w/a", "/w/b"]);
    assert_eq!(acp("move", json!({"source": "/w/a", "destination": "/w/b"})).paths, ["/w/a", "/w/b"]);
    assert_eq!(acp("edit", json!({"input": "{\"path\": \"/w/z\"}"})).paths, ["/w/z"]);
    let agy = describe_agy_tool("write_to_file", Some(&json!({"TargetFile": "/w/a", "CodeContent": "x"})));
    assert_eq!((agy.category.as_str(), agy.paths), ("write", vec!["/w/a".to_string()]));
    let agy2 = describe_agy_tool("write_to_file", Some(&json!({"TargetFile": "/w/a", "Destination": "/w/b", "CodeContent": "/home/u/.ssh/id"})));
    assert_eq!(agy2.paths, ["/w/a", "/w/b"]);
}

#[test]
fn 寫入請求形狀_內容欄位提到路徑不算要寫的路徑() {
    let text = "see /home/u/.ssh/id and ~/.claude/x";
    for raw in [
        json!({"path": "/w/a.txt", "content": text}),
        json!({"path": "/w/a.txt", "file_text": text}),
        json!({"path": "/w/a.txt", "newText": text, "patch": text, "diff": text}),
        json!({"edits": [{"path": "/w/a.txt", "newText": text}]}),
    ] {
        assert_eq!(acp("edit", raw.clone()).paths, ["/w/a.txt"], "{raw}");
    }
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    let req = acp("edit", json!({"path": "/w/a.txt", "content": text}));
    assert_eq!(decide(&p, &req, Path::new("/w")).0, Verdict::Allow);
}

#[test]
fn 寫入判定_其他欄位名取到的路徑照樣比白名單() {
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    for raw in [json!({"target_file": "/elsewhere/a"}), json!({"edits": [{"path": "/w/ok"}, {"path": "/elsewhere/b"}]}), json!({"source": "/w/a", "destination": "/elsewhere/c"})] {
        assert_eq!(decide(&p, &acp("edit", raw.clone()), Path::new("/w")).0, Verdict::Deny, "{raw}");
    }
    assert_eq!(decide(&p, &acp("edit", json!({"target_file": "/w/sub/a"})), Path::new("/w")).0, Verdict::Allow);
}

#[cfg(unix)]
#[test]
fn 路徑比對_捷徑與上一層都照實際位置() {
    let d = tempfile::tempdir().unwrap();
    let w = d.path().join("work");
    let outside = d.path().join("other").join("sub");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, w.join("link")).unwrap();
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&w)]})), &w);
    let verdict = |path: String| decide(&p, &Req { category: "write".into(), paths: vec![path], ..Default::default() }, &w).0;
    assert_eq!(verdict(s(&w.join("link").join("x"))), Verdict::Deny, "捷徑指到外面");
    assert_eq!(verdict(s(&w.join("link").join("new").join("deeper").join("x"))), Verdict::Deny, "還不存在的部分接在最近存在的那一層後面比");
    assert_eq!(verdict(format!("{}/link/../notes", s(&w))), Verdict::Deny, "捷徑的上一層是目標的上一層");
    assert_eq!(verdict("link/x".into()), Verdict::Deny, "相對路徑");
    assert_eq!(verdict(s(&w.join("new").join("dir").join("x"))), Verdict::Allow, "資料夾內還不存在的路徑照常放行");
    assert_eq!(verdict(s(&w.join("a").join("..").join("b"))), Verdict::Allow);
    assert_eq!(verdict(s(&outside.join("x"))), Verdict::Deny, "白名單外面");
}

#[cfg(unix)]
#[test]
fn 路徑比對_白名單資料夾自己經過捷徑也照常() {
    let d = tempfile::tempdir().unwrap();
    let real = d.path().join("real");
    let alias = d.path().join("alias");
    std::fs::create_dir_all(&real).unwrap();
    std::os::unix::fs::symlink(&real, &alias).unwrap();
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&alias)]})), &alias);
    let req = |path: String| Req { category: "write".into(), paths: vec![path], ..Default::default() };
    assert_eq!(decide(&p, &req(s(&alias.join("x"))), &alias).0, Verdict::Allow);
    assert_eq!(decide(&p, &req(s(&alias.join("n").join("x"))), &alias).0, Verdict::Allow);
}

#[cfg(unix)]
#[test]
fn 路徑比對_敏感位置照實際位置() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(h.join(".ssh").join("keys")).unwrap();
    std::os::unix::fs::symlink(h.join(".ssh").join("keys"), w.join("link")).unwrap();
    assert!(sensitive_write(&[s(&w.join("link").join("x"))], &h, &w, None));
    assert!(sensitive_write(&[s(&w.join("link").join("new").join("x"))], &h, &w, None));
    assert!(sensitive_write(&[format!("{}/link/../y", s(&w))], &h, &w, None), "上一層也照實際位置");
    assert!(!sensitive_write(&[s(&w.join("plain").join("x"))], &h, &w, None));
}

#[cfg(unix)]
#[test]
fn 路徑比對_不存在的那層退回之後仍照實際位置() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    let outside = d.path().join("other");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    std::os::unix::fs::symlink(&outside, w.join("link")).unwrap();
    std::os::unix::fs::symlink(h.join(".ssh"), w.join("keep")).unwrap();
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&w)]})), &w);
    let verdict = |path: String| decide(&p, &Req { category: "write".into(), paths: vec![path], ..Default::default() }, &w).0;
    assert_eq!(verdict(format!("{}/missing/../link/x", s(&w))), Verdict::Deny);
    assert!(sensitive_write(&[format!("{}/missing/../keep/x", s(&w))], &h, &w, None));
}

#[cfg(unix)]
#[test]
fn 路徑比對_斷掉的捷徑與繞圈的捷徑() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    std::fs::create_dir_all(&w).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    std::os::unix::fs::symlink(d.path().join("not-yet").join("deep"), w.join("dangling")).unwrap();
    std::os::unix::fs::symlink(h.join(".ssh").join("later"), w.join("sens")).unwrap();
    std::os::unix::fs::symlink("b", w.join("a")).unwrap();
    std::os::unix::fs::symlink("a", w.join("b")).unwrap();
    std::os::unix::fs::symlink("rel-target", w.join("relative")).unwrap();
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&w)]})), &w);
    let verdict = |path: String| decide(&p, &Req { category: "write".into(), paths: vec![path], ..Default::default() }, &w).0;
    assert_eq!(verdict(s(&w.join("dangling"))), Verdict::Deny, "指到還不存在的外面位置");
    assert_eq!(verdict(s(&w.join("dangling").join("x"))), Verdict::Deny);
    assert_eq!(verdict(s(&w.join("a").join("x"))), Verdict::Deny, "互指繞圈超過次數當成不在白名單內");
    assert_eq!(verdict(s(&w.join("relative"))), Verdict::Allow, "相對的捷徑指到資料夾內還不存在的名字");
    assert!(sensitive_write(&[s(&w.join("sens"))], &h, &w, None), "指到敏感位置底下還不存在的名字");
    assert!(sensitive_write(&[s(&w.join("a").join("x"))], &h, &w, None), "繞圈的當成敏感");
}

#[test]
fn 寫入請求取不到路徑_只記工具名與欄位名() {
    let none = acp("edit", json!({"changes_blob": "x", "note": "/home/u/.ssh/id"}));
    let note = no_path_note(&none).unwrap();
    assert!(note.contains("edit") && note.contains("changes_blob") && note.contains("note"), "{note}");
    assert!(!note.contains(".ssh") && !note.contains("/home/u"), "不記內容：{note}");
    let keyed = no_path_note(&Req { category: "write".into(), tool: "edit".into(), param_keys: vec!["/home/u/.ssh/id".into(), "C:\\x\\y".into(), "note".into()], ..Default::default() }).unwrap();
    assert!(keyed.contains("note") && keyed.contains("路徑形的欄位名") && !keyed.contains(".ssh") && !keyed.contains("C:"), "{keyed}");
    assert!(no_path_note(&acp("edit", json!({"path": "/w/a"}))).is_none());
    assert!(no_path_note(&acp("read", json!({"note": "x"}))).is_none());
}

#[test]
fn 寫入請求形狀_協定的差異內容也帶路徑() {
    let shown = json!([{"type": "diff", "path": "/w/a", "oldText": "/home/u/.ssh/id", "newText": "x"}, {"type": "content", "content": {"type": "text", "text": "/home/u/.claude/x"}}]);
    let req = describe_acp_request(&json!({"toolCall": {"kind": "edit", "content": shown}}));
    assert_eq!(req.paths, ["/w/a"]);
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    let out = describe_acp_request(&json!({"toolCall": {"kind": "edit", "content": [{"type": "diff", "path": "/elsewhere/a", "newText": "x"}]}}));
    assert_eq!(decide(&p, &out, Path::new("/w")).0, Verdict::Deny);
}

#[cfg(unix)]
#[test]
fn 路徑比對_先收掉上一層再解捷徑的算法也要過() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    let outside = d.path().join("outside");
    std::fs::create_dir_all(w.join("a").join("b")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    std::os::unix::fs::symlink(w.join("a").join("b"), w.join("link")).unwrap();
    std::os::unix::fs::symlink(&outside, w.join("esc")).unwrap();
    std::os::unix::fs::symlink(h.join(".ssh"), w.join("keep")).unwrap();
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&w)]})), &w);
    let verdict = |path: String| decide(&p, &Req { category: "write".into(), paths: vec![path], ..Default::default() }, &w).0;
    assert_eq!(verdict(format!("{}/link/../esc/x.txt", s(&w))), Verdict::Deny);
    assert_eq!(verdict(format!("{}/link/../fine/x.txt", s(&w))), Verdict::Allow);
    assert!(sensitive_write(&[format!("{}/link/../keep/x", s(&w))], &h, &w, None));
    assert!(!sensitive_write(&[format!("{}/link/../fine/x", s(&w))], &h, &w, None));
}

#[test]
fn 路徑比對_視窗系統的前綴與大小寫() {
    let n = |s: &str, fold: bool| norm_as(Path::new(s), fold, true);
    assert_eq!(n("\\\\?\\C:\\work\\x", true), "c:/work/x");
    assert!(within(&n("\\\\?\\C:\\work\\x", true), &n("C:\\work", true)));
    assert!(within(&n("C:\\WORK\\x", true), &n("c:\\work", true)));
    assert!(!within(&n("C:\\WORK\\x", false), &n("c:\\work", false)));
    assert_eq!(n("\\\\?\\UNC\\srv\\share\\x", false), "//srv/share/x");
    assert_eq!(n("\\\\?\\UNC\\srv\\share\\x", false), n("\\\\srv\\share\\x", false));
    assert_eq!(n("\\\\?\\unc\\SRV\\Share\\x", true), "//srv/share/x");
    assert!(within(&n("\\\\?\\UNC\\srv\\share\\sub\\x", true), &n("\\\\srv\\share", true)));
    assert!(!within(&n("\\\\?\\UNC\\srv\\share2\\x", true), &n("\\\\srv\\share", true)));
}

#[test]
fn 寫入請求形狀_內容欄位只丟字串_欄位名看最後一個字() {
    let paths = |raw: Value| acp("edit", raw).paths;
    assert_eq!(paths(json!({"text_file": "/w/a"})), ["/w/a"]);
    assert_eq!(paths(json!({"patch_path": "/w/a"})), ["/w/a"]);
    assert_eq!(paths(json!({"data_dir": "/w/a"})), ["/w/a"]);
    assert_eq!(paths(json!({"data": {"path": "/outside/a"}})), ["/outside/a"]);
    assert_eq!(paths(json!({"patch": {"files": ["/w/a", "/w/b"]}})), ["/w/a", "/w/b"]);
    assert_eq!(paths(json!({"metadata": {"file": "/w/a"}, "context": {"path": "/w/b"}, "database": {"path": "/w/c"}})), ["/w/a", "/w/b", "/w/c"]);
    assert!(paths(json!({"file_text": "/home/u/.ssh/id", "newText": "/home/u/.ssh/id", "data": "/home/u/.ssh/id", "patch": ["/x/y"]})).is_empty());
    assert!(paths(json!({"new_source": "/home/u/.ssh/id", "old_source": "/x/y", "cell_source": "/x/z"})).is_empty());
    assert_eq!(paths(json!({"source": "/w/a"})), ["/w/a"], "搬檔的來源仍是路徑");
}

#[test]
fn 寫入請求形狀_改檔工具的新舊文字是內容_即使剛好是_json() {
    let edit = json!({"file_path": "/w/package.json", "old_string": "{\"path\":\"/usr/lib/a\"}", "new_string": "{\"path\":\"/usr/lib/b\"}"});
    assert_eq!(acp("edit", edit.clone()).paths, ["/w/package.json"]);
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    assert_eq!(decide(&p, &acp("edit", edit), Path::new("/w")).0, Verdict::Allow);
    for raw in [
        json!({"path": "/w/a", "old_str": "{\"path\":\"/x\"}", "new_str": "{\"path\":\"/y\"}"}),
        json!({"path": "/w/a", "edits": [{"old_string": "[\"/x\"]", "new_string": "{\"file\":\"/y\"}"}]}),
        json!({"TargetFile": "/w/a", "ReplacementChunks": [{"TargetContent": "{\"path\":\"/x\"}", "ReplacementContent": "{\"path\":\"/y\"}"}]}),
        json!({"path": "/w/a", "replacement": "{\"path\":\"/x\"}", "instruction": "{\"path\":\"/etc/x\"}", "description": "{\"path\":\"/etc/y\"}", "comment": "{\"path\":\"/etc/z\"}"}),
    ] {
        assert_eq!(acp("edit", raw.clone()).paths, [raw.get("path").or(raw.get("TargetFile")).unwrap().as_str().unwrap()], "{raw}");
    }
    let agy = describe_agy_tool("replace_file_content", Some(&json!({"TargetFile": "/w/a", "TargetContent": "x", "ReplacementContent": "{\"path\":\"/etc/x\"}"})));
    assert!(agy.paths.contains(&"/w/a".to_string()) && !agy.paths.iter().any(|p| p.contains("/etc/x")), "{:?}", agy.paths);
}

#[test]
fn 寫入請求形狀_搬移改名的鍵與值都是路徑_一般物件的值是內容() {
    let paths = |raw: Value| acp("move", raw).paths;
    assert_eq!(paths(json!({"rename": {"/w/a": "/outside/k"}})), ["/w/a", "/outside/k"]);
    assert_eq!(paths(json!({"moves": {"/w/a": "/outside/k", "/w/b": "/outside/m"}})), ["/w/a", "/outside/k", "/w/b", "/outside/m"]);
    assert_eq!(paths(json!({"files": {"/w/a": "內容 /etc/y"}})), ["/w/a"]);
    assert_eq!(paths(json!({"changes": {"/w/a": "/etc/y"}})), ["/w/a"]);
    assert!(paths(json!({"moves": {"a.txt": "/etc/x"}})).contains(&"/etc/x".to_string()));
    assert!(paths(json!({"rename": {"changes.diff": "/etc/x"}})).contains(&"/etc/x".to_string()));
    assert!(paths(json!({"rename": {"files": {"/w/a": "/etc/x"}}})).contains(&"/etc/x".to_string()));
    assert!(paths(json!({"rename": {"files": {"/w/a": "/etc/x"}}})).contains(&"/w/a".to_string()));
    assert_eq!(paths(json!({"path": "/w/a", "contents": "{\"compilerOptions\":{\"outDir\":\"/dist\"}}"})), ["/w/a"]);
    assert_eq!(paths(json!({"path": "/w/a", "content": "{\"compilerOptions\":{\"outDir\":\"/dist\"}}"})), ["/w/a"]);
}

#[test]
fn 寫入請求形狀_欄位名帶路徑字就不當內容_即使最後一個字像內容() {
    let paths = |raw: Value| acp("edit", raw).paths;
    for key in ["path_str", "dest_str", "file_path_string", "path_text", "dst_data", "uri_body", "url_code", "dir_message", "destination_comment", "target_description", "dir_comment", "source_instruction", "target_str", "output_string", "from_string", "to_str", "save_as_string"] {
        assert_eq!(paths(json!({ key: "/etc/x" })), ["/etc/x"], "{key}");
    }
    assert_eq!(paths(json!({"path": "/w/a", "path_str": "/etc/x"})), ["/w/a", "/etc/x"]);
    assert!(paths(json!({"old_string": "/etc/x", "new_str": "/etc/y", "replacement": "/etc/z", "instruction": "/etc/q", "description": "/etc/r", "comment": "/etc/s", "oldString": "/etc/a", "newStr": "/etc/b"})).is_empty());
    assert_eq!(paths(json!({"file_text": "/etc/x", "path": "/w/a"})), ["/w/a"], "file_text 維持內容");
    assert!(paths(json!({"file_text": "/etc/x", "target_content": "/etc/y"})).is_empty(), "強的內容字仍然優先");
}

#[test]
fn 寫入請求形狀_路徑當物件的鍵_值是內容() {
    let paths = |raw: Value| acp("edit", raw).paths;
    assert_eq!(paths(json!({"files": {"/etc/x": "內容 /etc/y"}})), ["/etc/x"]);
    assert_eq!(paths(json!({"changes": {"/w/a": {"type": "add", "content": "/etc/y"}, "C:\\w\\b": "z", "~/c": "z", "file:///w/d": {"k": "/etc/q"}}})), ["/w/a", "C:\\w\\b", "~/c", "file:///w/d"]);
    assert_eq!(paths(json!({"$schema": "x", "description": "/etc/y", "a b": "c", "tomorrow": "d", "path": "/w/a", "a:b": "e"})), ["/w/a"]);
    assert_eq!(paths(json!({"edits": [{"/w/a": "x"}, {"/w/b": {"nested": "/etc/z"}}]})), ["/w/a", "/w/b"]);
    assert_eq!(paths(json!({"files": {"~": "x", "C:": "y", "file:a": "z", "D:\\q": "w"}})), ["~", "C:", "file:a", "D:\\q"]);
}

#[test]
fn 寫入請求形狀_整字比對的欄位名() {
    let paths = |raw: Value| acp("move", raw).paths;
    assert_eq!(paths(json!({"from": "/w/a", "to": "/w/b"})), ["/w/a", "/w/b"]);
    assert_eq!(paths(json!({"out": "/w/a", "into": "/w/b", "save_as": "/w/c", "new_name": "/w/d"})), ["/w/a", "/w/b", "/w/c", "/w/d"]);
    assert_eq!(paths(json!({"saveAs": "/w/a", "newName": "/w/b", "outFile": "/w/c"})), ["/w/a", "/w/b", "/w/c"]);
    assert_eq!(paths(json!({"newname": "/w/a"})), ["/w/a"]);
    assert!(paths(json!({"name": "/w/a", "link": "/w/b", "abs": "/w/c"})).is_empty(), "太常見的字不加");
    assert!(paths(json!({"tomorrow": "/w/a", "outcome": "/w/b", "intonation": "/w/c", "fromage": "/w/d"})).is_empty(), "不是整字就不算");
}

#[test]
fn 寫入請求形狀_欄位名拆字認駝峰與底線() {
    let paths = |raw: Value| acp("edit", raw).paths;
    assert_eq!(paths(json!({"dataPath": "/w/a"})), ["/w/a"]);
    assert_eq!(paths(json!({"contextPath": "/w/a"})), ["/w/a"]);
    assert_eq!(paths(json!({"messagePath": "/w/a", "codeFile": "/w/b"})), ["/w/a", "/w/b"]);
    assert_eq!(paths(json!({"textDocument": {"uri": "/w/a"}})), ["/w/a"]);
    assert_eq!(paths(json!({"content": {"path": "/w/a"}})), ["/w/a"]);
    assert_eq!(paths(json!({"path": "/w/a", "dataPath": "/etc/x"})), ["/w/a", "/etc/x"]);
    assert!(paths(json!({"dataText": "/etc/x", "contextMessage": "/etc/y", "newText": "/etc/z"})).is_empty());
}

#[cfg(unix)]
fn link_chain(w: &Path, n: usize) {
    for i in 1..=n {
        let next = if i == n { "nowhere".to_string() } else { format!("l{}", i + 1) };
        std::os::unix::fs::symlink(next, w.join(format!("l{i}"))).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn 路徑比對_捷徑次數剛好四十放行_四十一拒絕() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w40 = h.join("w40");
    let w41 = h.join("w41");
    std::fs::create_dir_all(&w40).unwrap();
    std::fs::create_dir_all(&w41).unwrap();
    link_chain(&w40, 40);
    link_chain(&w41, 41);
    let check = |w: &Path| {
        let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(w)]})), w);
        decide(&p, &Req { category: "write".into(), paths: vec![s(&w.join("l1"))], ..Default::default() }, w)
    };
    assert_eq!(check(&w40).0, Verdict::Allow);
    let (v41, why) = check(&w41);
    assert_eq!(v41, Verdict::Deny);
    assert!(why.contains("解不開") && !why.contains("白名單資料夾之外"), "{why}");
    assert!(!sensitive_write(&[s(&w40.join("l1"))], &h, &w40, None));
    assert!(sensitive_write(&[s(&w41.join("l1"))], &h, &w41, None));
}

fn url(p: &Path) -> String {
    format!("file:///{}", s(p).replace('\\', "/").trim_start_matches('/'))
}

fn roots_with_home(h: &Path) -> Arc<SensitiveRoots> {
    Arc::new(SensitiveRoots::build(&[h.to_path_buf()], &[]))
}

#[test]
fn 路徑比對_原樣與展開後都要過() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    std::fs::create_dir_all(&w).unwrap();
    let (mut p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&w)]})), &w);
    p.sensitive = Some(roots_with_home(&h));
    let verdict = |path: &str| decide(&p, &Req { category: "write".into(), paths: vec![path.into()], ..Default::default() }, &w).0;
    for outside in ["~/notes.txt", "$HOME/notes.txt", "${HOME}/notes.txt", "%USERPROFILE%/notes.txt", "~"] {
        assert_eq!(verdict(outside), Verdict::Deny, "{outside}");
    }
    for ordinary in ["routes/$id.tsx", "50%off.txt", "a%b%c.txt", "~foo/x", "sub/$HOMEWORK/x.txt"] {
        assert_eq!(verdict(ordinary), Verdict::Allow, "{ordinary}");
    }
    assert_eq!(verdict(&url(&w.join("a.txt"))), Verdict::Allow);
    assert_eq!(verdict(&url(&h.join("elsewhere").join("a.txt"))), Verdict::Deny);
    assert_eq!(verdict("file://other-host/share/a.txt"), Verdict::Deny);
}

#[test]
fn 路徑比對_展開後落在敏感位置也算() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    std::fs::create_dir_all(&w).unwrap();
    let roots = roots_with_home(&h);
    let hit = |path: &str| sensitive_write(&[path.to_string()], &h, &w, Some(&roots));
    for sensitive in ["~/.ssh/x", "$HOME/.claude/x", "${HOME}/.ssh/x", "%USERPROFILE%/.gemini/x"] {
        assert!(hit(sensitive), "{sensitive}");
    }
    assert!(hit(&url(&h.join(".ssh").join("x"))));
    for ordinary in ["~/notes.txt", "routes/$id.tsx", "50%off.txt", "$HOMEWORK/.ssh/x"] {
        assert!(!hit(ordinary), "{ordinary}");
    }
}

#[test]
fn 路徑比對_大小寫與視窗系統的寫法() {
    let n = |s: &str, fold: bool, win: bool| norm_as(Path::new(s), fold, win);
    assert_eq!(n("/Users/u/.SSH/id", true, false), "/users/u/.ssh/id");
    assert_eq!(n("/Users/u/.SSH/id", false, false), "/Users/u/.SSH/id");
    assert_eq!(n("C:\\Users\\u\\.ssh.\\id", true, true), "c:/users/u/.ssh/id");
    assert_eq!(n("C:\\Users\\u\\.ssh \\id", true, true), "c:/users/u/.ssh/id");
    assert_eq!(n("\\\\.\\C:\\Users\\u\\.ssh\\id", true, true), "c:/users/u/.ssh/id");
    assert_eq!(n("\\\\?\\C:\\Users\\u\\.ssh\\id", true, true), "c:/users/u/.ssh/id");
    assert_eq!(n("C:\\Users\\u\\..\\x\\.\\y", true, true), "c:/users/u/../x/./y");
    assert_eq!(n("/home/u/.ssh./id", false, false), "/home/u/.ssh./id", "非視窗系統名字尾巴的點是名字的一部分");
}

#[test]
fn 路徑比對_視窗系統上只有點與空白的名字解不出位置() {
    for odd in ["C:\\w\\.. \\x", "a/.../b", "a/ /b", "a\\...\\b", "/w/.  /x", "x/. ."] {
        assert!(odd_win_segment(odd), "{odd}");
        assert!(real_forms_as(Path::new("/w"), odd, true).is_none(), "{odd}");
        assert!(real_forms_as(Path::new("/w"), odd, false).is_some(), "{odd}：非視窗系統維持普通檔名");
    }
    for fine in ["a/./b", "a/../b", "a//b", "a/.hidden/b", "a/b./c", "a/b /c", "C:\\w\\x", "/w/", "...x/y", "a/.x./b"] {
        assert!(!odd_win_segment(fine), "{fine}");
        assert!(real_forms_as(Path::new("/w"), fine, true).is_some(), "{fine}");
    }
}

#[cfg(unix)]
#[test]
fn 路徑比對_視窗系統的名字寫法照實際位置() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().join("home");
    let w = h.join("work");
    let outside = d.path().join("outside");
    std::fs::create_dir_all(w.join("sub")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(h.join(".ssh")).unwrap();
    std::os::unix::fs::symlink(&outside, w.join("link")).unwrap();
    std::os::unix::fs::symlink(h.join(".ssh"), w.join("keep")).unwrap();
    let dirs = vec![w.clone()];
    for tail in ["link./f.txt", "link /f.txt", "link.../f.txt", "link. ./f.txt", "sub/../link./f.txt"] {
        let path = s(&w.join(tail));
        assert!(!inside_dirs_as(&path, &dirs, &w, None, true), "{tail}");
        assert!(inside_dirs_as(&path, &dirs, &w, None, false), "{tail}");
    }
    assert!(inside_dirs_as(&s(&w.join("sub").join("f.txt")), &dirs, &w, None, true));
    assert!(inside_dirs_as(&s(&w.join("plain.txt")), &dirs, &w, None, true));
    assert!(sensitive_write_as(&[s(&w.join("keep./x"))], &h, &w, None, true));
    assert!(!sensitive_write_as(&[s(&w.join("keep./x"))], &h, &w, None, false));
    assert!(real_forms_as(&w, &s(&w.join("a/.../b")), true).is_none(), "解不出位置");
    std::os::unix::fs::symlink("odd/.../target", w.join("odd_link")).unwrap();
    assert!(real_forms_as(&w, &s(&w.join("odd_link").join("x")), true).is_none(), "解不出位置");
    assert!(real_forms_as(&w, &s(&w.join("odd_link").join("x")), false).is_some());
    let dotted = h.join("wk.");
    std::fs::create_dir_all(&dotted).unwrap();
    assert!(inside_dirs_as(&s(&dotted.join("f.txt")), &[dotted.clone()], &h, None, true), "白名單資料夾用同一個算法");
}

#[test]
fn 寫入請求形狀_像_json_卻解不開的字串照讀取側處理() {
    let paths = |raw: Value| acp("edit", raw).paths;
    assert_eq!(paths(json!({"note": "{\"path\":\"/etc/x\""})), ["{\"path\":\"/etc/x\""]);
    assert_eq!(paths(json!({"note": "[\"/etc/x\", "})), ["[\"/etc/x\", "]);
    assert_eq!(paths(json!({"path": "/w/a", "note": "{broken}"})).len(), 2);
    assert_eq!(paths(json!({"path": "/w/a", "note": "[id]/page.tsx", "other": "[WIP] 修正"})), ["/w/a"], "一般字串不受影響");
    assert_eq!(paths(json!({"path": "/w/a", "new_string": "{\"path\":\"/etc/x\""})), ["/w/a"], "內容欄位仍然整個跳過");
    let deep = (0..8).fold("\"/etc/x\"".to_string(), |inner, _| serde_json::to_string(&json!({ "a": inner })).unwrap());
    let left = paths(json!({ "note": deep }));
    assert!(left.len() == 1 && path_unresolvable(&left[0]), "層數超過上限、還沒解開的原樣收進來：{left:?}");
    for bad in ["{\"a\":1", "[\"/etc/x\"", "\"{\\\"p\\\":1}\"", "a\nb", "a\0b"] {
        assert!(path_unresolvable(bad), "{bad:?}");
    }
    for fine in ["[id]/page.tsx", "{id}.txt", "/w/a.txt", "a b/c"] {
        assert!(!path_unresolvable(fine), "{fine:?}");
    }
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    let req = Req { category: "write".into(), paths: vec!["{\"path\":\"/etc/x\"".into()], ..Default::default() };
    let (v, why) = decide(&p, &req, Path::new("/w"));
    assert_eq!(v, Verdict::Deny);
    assert!(why.contains("解不開"), "{why}");
    assert!(sensitive_write(&["{\"p\":".into()], Path::new("/h"), Path::new("/w"), None));
}

#[cfg(windows)]
#[test]
fn 路徑比對_視窗系統的連接點照實際位置() {
    use crate::nowin::NoWindow;
    let d = tempfile::tempdir().unwrap();
    let w = d.path().join("work");
    let outside = d.path().join("outside");
    std::fs::create_dir_all(w.join("sub")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    let made = std::process::Command::new("cmd").no_window().args(["/C", "mklink", "/J", s(&w.join("link")).as_str(), s(&outside).as_str()]).output().unwrap();
    assert!(made.status.success(), "mklink /J：{}", String::from_utf8_lossy(&made.stdout));
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": [s(&w)]})), &w);
    let verdict = |path: String| decide(&p, &Req { category: "write".into(), paths: vec![path], ..Default::default() }, &w).0;
    for tail in ["link\\f.txt", "link.\\f.txt", "link \\f.txt", "link...\\f.txt", "sub\\..\\link.\\f.txt"] {
        assert_eq!(verdict(s(&w.join(tail))), Verdict::Deny, "{tail}");
    }
    assert_eq!(verdict(s(&w.join("sub").join("f.txt"))), Verdict::Allow);
}
