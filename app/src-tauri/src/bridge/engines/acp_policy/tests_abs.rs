use super::*;
use serde_json::json;

fn got(kind: &str, raw: Value) -> Vec<String> {
    describe_acp_request(&json!({"toolCall": {"kind": kind, "rawInput": raw}})).paths
}

#[test]
fn 寫入請求形狀_其他欄位名與頂層字串陣列裡的絕對路徑也收() {
    assert_eq!(got("edit", json!("/etc/x")), ["/etc/x"]);
    assert_eq!(got("edit", json!(["/etc/x", "~/.ssh/id"])), ["/etc/x", "~/.ssh/id"]);
    assert_eq!(got("edit", json!({"a": ["/etc/z"]})), ["/etc/z"]);
    assert_eq!(got("edit", json!({"note": {"deep": "C:\\Users\\a\\f"}})), ["C:\\Users\\a\\f"]);
    for form in ["~/a", "~", "\\\\srv\\share\\a", "file:///etc/x", "$HOME/a", "${HOME}/a", "%USERPROFILE%\\a", "D:/a", "c:\\a b\\c d"] {
        assert_eq!(got("edit", json!({"opt": form})), [form], "{form}");
    }
}

#[test]
fn 寫入請求形狀_內容欄位與一般句子裡的路徑樣字串不收() {
    let text = "/etc/passwd";
    for raw in [
        json!({"path": "/w/a", "old_string": text, "new_string": text}),
        json!({"path": "/w/a", "contents": text}),
        json!({"path": "/w/a", "contents": {"inner": text, "list": [text]}}),
        json!({"changes": {"/w/a": {"detail": text}}}),
        json!({"path": "/w/a", "edits": [{"old_str": text, "new_str": text, "replacement": text}]}),
        json!({"path": "/w/a", "note": "see /etc/passwd for details", "price": "$5", "pct": "50%", "tilde": "~foo", "rel": "src/a.rs"}),
    ] {
        assert_eq!(got("edit", raw.clone()).first().map(String::as_str), Some("/w/a"), "{raw}");
        assert!(!got("edit", raw.clone()).contains(&text.to_string()), "{raw}");
    }
    assert_eq!(got("edit", json!({"path": "/w/a", "c1": "// 說明文字", "c2": "//", "c3": "\\\\ x", "c4": "\\\\", "c5": "/ x y"})), ["/w/a"], "註解與空白開頭的不收");
    assert_eq!(got("edit", json!({"path": "/w/a", "rel": "./x", "up": "../x", "dot": ".ssh/id"})), ["/w/a"], "相對寫法不收，路徑欄位以外的相對值照工作資料夾，不另判");
}

#[test]
fn 寫入判定_其他欄位裡的絕對路徑照樣比白名單() {
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    let verdict = |raw: Value| decide(&p, &describe_acp_request(&json!({"toolCall": {"kind": "edit", "rawInput": raw}})), Path::new("/w")).0;
    for raw in [json!("/elsewhere/a"), json!(["/w/a", "/elsewhere/a"]), json!({"opt": "/elsewhere/a"})] {
        assert_eq!(verdict(raw.clone()), Verdict::Deny, "{raw}");
    }
    assert_eq!(verdict(json!({"path": "/w/a", "opt": "/w/b"})), Verdict::Allow);
}

#[test]
fn 寫入判定_有欄位卻取不到路徑_只設白名單也要問本人() {
    let ask = |perm: Value| {
        let (p, _) = normalize_permissions(Some(&perm), Path::new("/w"));
        decide(&p, &describe_acp_request(&json!({"toolCall": {"kind": "edit", "rawInput": {"changes_blob": "x", "relative": "src/a.rs"}}})), Path::new("/w")).0
    };
    assert_eq!(ask(json!({"write": "allow"})), Verdict::Ask);
    assert_eq!(ask(json!({"write": "allow", "allow_dirs": ["/w"]})), Verdict::Ask);
    assert_eq!(ask(json!({"write": "allow", "write_dirs": ["/w"]})), Verdict::Deny);
    assert_eq!(ask(json!({"write": "deny"})), Verdict::Deny);
}

#[test]
fn 寫入判定_刪知識的工具帶編號沒路徑照常放行_其他有欄位沒路徑的寫入仍問本人() {
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow"})), Path::new("/w"));
    let delete = describe_agy_tool("delete_knowledge", Some(&json!({"KnowledgeId": "k-123"})));
    assert!(delete.paths.is_empty() && !delete.param_keys.is_empty(), "{delete:?}");
    assert_eq!(decide(&p, &delete, Path::new("/w")).0, Verdict::Allow);
    let other = Req { tool: "write_blob".into(), ..delete.clone() };
    assert_eq!(decide(&p, &other, Path::new("/w")).0, Verdict::Ask);
}

#[test]
fn 寫入請求形狀_其他欄位裡前面帶空白控制字元的網址與家目錄寫法也收() {
    for (raw, want) in [
        (" file:///home/u/.ssh/id", "file:///home/u/.ssh/id"),
        ("\tfile:///home/u/.ssh/id", "file:///home/u/.ssh/id"),
        ("\nfile:///home/u/.ssh/id", "file:///home/u/.ssh/id"),
        ("\r\n file:///home/u/.ssh/id\n", "file:///home/u/.ssh/id"),
        ("fi\tle:///home/u/.ssh/id", "file:///home/u/.ssh/id"),
        (" ~/.ssh/id ", "~/.ssh/id"),
        ("\t$HOME/.ssh/id\n", "$HOME/.ssh/id"),
    ] {
        assert_eq!(got("edit", json!({"path": "/w/a", "opt": raw})), ["/w/a".to_string(), want.to_string()], "{raw:?}");
    }
    assert_eq!(got("edit", json!({"path": "/w/a", "opt": " /home/u/x", "note": "a\nb"})), ["/w/a"], "前面帶空白的純路徑在作業系統上是相對檔名，不收");
}

#[test]
fn 寫入判定_沒登記只因名字被猜成寫入的外部工具_沒有路徑欄位也沒有補丁就照原本放行() {
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow"})), Path::new("/w"));
    let verdict = |tool: &str, params: Value| decide(&p, &describe_agy_tool(tool, Some(&params)), Path::new("/w")).0;
    for tool in ["create_issue", "mcp_remove_label", "create_task"] {
        assert_eq!(describe_agy_tool(tool, Some(&json!({"title": "t"}))).category, "write", "{tool}");
        assert_eq!(verdict(tool, json!({"title": "標題", "body": "內文"})), Verdict::Allow, "{tool}");
    }
    assert_eq!(verdict("create_issue", json!({"title": "t", "patch": "x"})), Verdict::Ask);
    assert_eq!(verdict("create_issue", json!({"title": "t", "diff": "x"})), Verdict::Ask);
    assert_eq!(verdict("create_issue", json!({"title": "t", "file_path": ""})), Verdict::Ask);
    assert_eq!(verdict("write_to_file", json!({"CodeContent": "x"})), Verdict::Ask, "登記過的寫入工具沒有路徑照樣問");
    assert_eq!(verdict("Delete_Knowledge", json!({"KnowledgeId": "k-1"})), Verdict::Allow, "例外不分大小寫");
}

#[test]
fn 寫入判定_網址有反斜線被擋時原因講明改法() {
    let (p, _) = normalize_permissions(Some(&json!({"write": "allow", "allow_dirs": ["/w"]})), Path::new("/w"));
    let req = Req { category: "write".into(), paths: vec!["file:///\\w\\a.txt".into()], ..Default::default() };
    let (v, why) = decide(&p, &req, Path::new("/w"));
    assert_eq!(v, Verdict::Deny);
    assert!(why.contains("反斜線") && why.contains("斜線"), "{why}");
}
