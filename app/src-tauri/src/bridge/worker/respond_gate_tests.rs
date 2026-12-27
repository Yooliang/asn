use super::*;

struct Host {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    work: PathBuf,
}

fn host() -> Host {
    let tmp = tempfile::tempdir().unwrap();
    let top = std::fs::canonicalize(tmp.path()).unwrap();
    let home = top.join("home");
    let work = home.join(".asn").join("T-收發室");
    for d in [home.join(".ssh"), home.join(".claude"), home.join("專案"), work.join("cwd"), work.join("attachments")] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::write(home.join(".ssh/id_ed25519"), "假的金鑰").unwrap();
    Host { _tmp: tmp, home, work }
}

impl Host {
    fn ask(&self, tool: &str, input: Value) -> Option<String> {
        let env = [("HOME".to_string(), self.home.display().to_string())];
        refusal(&self.work, &json!({ "tool_name": tool, "tool_input": input }).to_string(), &env, self.home.clone())
    }
    fn at(&self, p: &str) -> String {
        self.home.join(p).display().to_string()
    }
}

#[test]
fn _1917_讀取_列出_搜尋照同一份位置清單核對() {
    let h = host();
    let own = h.work.join("cwd/筆記.md").display().to_string();
    for (tool, input) in [
        ("Read", json!({ "file_path": h.at(".ssh/id_ed25519") })),
        ("Read", json!({ "file_path": h.at(".asn/T.key") })),
        ("Read", json!({ "file_path": h.at(".claude/.credentials.json") })),
        ("Read", json!({ "file_path": "../../../.ssh/id_ed25519" })),
        ("Read", json!({ "file_path": "/proc/self/environ" })),
        ("Glob", json!({ "pattern": h.at(".ssh/*") })),
        ("Glob", json!({ "pattern": "../../../.ssh/*" })),
        ("Glob", json!({ "pattern": "**/*.key", "path": h.at(".asn") })),
        ("Glob", json!({ "pattern": "~/.ssh/*" })),
        ("Grep", json!({ "pattern": "BEGIN", "path": h.at("") })),
        ("LS", json!({ "path": h.at(".ssh") })),
    ] {
        assert!(h.ask(tool, input.clone()).is_some(), "要擋：{tool} {input}");
    }
    for (tool, input) in [
        ("Read", json!({ "file_path": own })),
        ("Read", json!({ "file_path": "筆記.md" })),
        ("Read", json!({ "file_path": h.at("專案/說明.md") })),
        ("Read", json!({ "file_path": h.work.join("attachments/圖.png") })),
        ("Glob", json!({ "pattern": "**/*.md" })),
        ("Glob", json!({ "pattern": "*.rs", "path": h.at("專案") })),
        ("Grep", json!({ "pattern": "../TODO" })),
        ("WebSearch", json!({ "query": "天氣" })),
    ] {
        assert_eq!(h.ask(tool, input.clone()), None, "要放行：{tool} {input}");
    }
}

#[test]
fn _1917_寫檔照工作資料夾核對_捷徑看實際位置() {
    let h = host();
    for tool in ["Write", "Edit", "MultiEdit"] {
        assert_eq!(h.ask(tool, json!({ "file_path": h.work.join("cwd/報告.md") })), None, "{tool}");
        assert_eq!(h.ask(tool, json!({ "file_path": "子資料夾/報告.md" })), None, "{tool}");
        for out in [h.at("專案/a.md"), h.at(".bashrc"), "../別人.md".into(), h.work.join("mailbox-settings.json").display().to_string()] {
            assert!(h.ask(tool, json!({ "file_path": out })).is_some(), "{tool} {out}");
        }
    }
    assert!(h.ask("NotebookEdit", json!({ "notebook_path": h.at("專案/a.ipynb") })).is_some());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(h.home.join("專案"), h.work.join("cwd/捷徑")).unwrap();
        assert!(h.ask("Write", json!({ "file_path": "捷徑/a.md" })).is_some());
        std::os::unix::fs::symlink(h.home.join(".ssh"), h.work.join("cwd/鑰匙")).unwrap();
        assert!(h.ask("Read", json!({ "file_path": "鑰匙/id_ed25519" })).is_some());
    }
}

#[test]
fn _1917_看不懂的要求不放行() {
    let h = host();
    let env = [];
    for bad in ["", "不是 json", "{}", r#"{"tool_name":7}"#] {
        assert!(refusal(&h.work, bad, &env, h.home.clone()).is_some(), "{bad}");
    }
    for (tool, input) in [("Read", json!({})), ("Read", json!({ "file_path": ["/a"] })), ("Write", json!({ "file_path": " " })), ("Glob", json!({ "pattern": 3 })), ("Grep", json!({ "path": {} }))] {
        assert!(h.ask(tool, input.clone()).is_some(), "{tool} {input}");
    }
}

#[test]
fn _1917_設定檔掛上每個工具的核對() {
    let v: Value = serde_json::from_str(&settings("/opt/asn/asn-cli respond-gate --dir /w || exit 2")).unwrap();
    let one = &v["hooks"]["PreToolUse"][0];
    assert_eq!((one["matcher"].as_str(), one["hooks"][0]["onFailure"].as_str(), v["disableAllHooks"].as_bool()), (Some("*"), Some("block"), Some(false)));
    assert!(one["hooks"][0]["command"].as_str().unwrap().ends_with("|| exit 2"));
}
