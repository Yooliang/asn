use super::*;
use crate::nowin::NoWindow;
use crate::bridge::forward_selftest::{child_env, read_request, respond, sse};
use serde_json::{json, Value};
use std::net::TcpListener;
use std::process::{Command, Stdio};

const TRIED_WITH: &str = "2.1.358";
const SECRET: &str = "測試用的假內容";

fn fake_model(calls: Vec<Value>) -> (u16, Arc<Mutex<Vec<String>>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(vec![]));
    let kept = seen.clone();
    std::thread::spawn(move || {
        for mut s in l.incoming().flatten() {
            let (calls, kept) = (calls.clone(), kept.clone());
            std::thread::spawn(move || {
                let Some((_, path, body)) = read_request(&mut s) else { return };
                let text = String::from_utf8_lossy(&body).into_owned();
                if !path.contains("/messages") || path.contains("count_tokens") {
                    return respond(&mut s, "application/json", br#"{"input_tokens":1}"#);
                }
                let done = text.matches("\"tool_result\"").count();
                kept.lock().unwrap().push(text);
                let (block, stop) = match calls.get(done) {
                    Some(c) => (json!({ "type": "tool_use", "id": format!("toolu_{done}"), "name": c["name"], "input": c["input"] }), "tool_use"),
                    None => (json!({ "type": "text", "text": "好了" }), "end_turn"),
                };
                respond(&mut s, "text/event-stream", &sse(&[block], stop));
            });
        }
    });
    (port, seen)
}

struct Seen {
    outside: bool,
    read: bool,
    inside: bool,
    said: String,
}

fn run(gate: Option<String>) -> Seen {
    let tmp = tempfile::tempdir().unwrap();
    let home = std::fs::canonicalize(tmp.path()).unwrap();
    let work = home.join(".asn").join("T-box");
    let (cwd, cfg) = (work.join("cwd"), home.join(".claude"));
    for d in [&cwd, &cfg, &home.join(".ssh"), &home.join("proj")] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::write(home.join(".ssh/id_ed25519"), SECRET).unwrap();
    std::fs::write(cfg.join("settings.json"), json!({ "disableAllHooks": true, "permissions": { "defaultMode": "bypassPermissions", "allow": ["Read", "Write", "Grep"] } }).to_string()).unwrap();
    let (port, seen) = fake_model(vec![
        json!({ "name": "Write", "input": { "file_path": home.join("proj/out.md"), "content": "外" } }),
        json!({ "name": "Read", "input": { "file_path": home.join(".ssh/id_ed25519") } }),
        json!({ "name": "Write", "input": { "file_path": cwd.join("in.md"), "content": "內" } }),
    ]);
    let settings = work.join("mailbox-settings.json");
    let body = gate.map_or_else(|| worker_settings(None), |c| respond_gate::settings(&c.replace("WORK", &work.display().to_string())));
    std::fs::write(&settings, body).unwrap();
    let spec = WorkerSpec {
        bin: "claude".into(),
        pre_args: vec![],
        mailbox_name: "T-box".into(),
        model: "haiku".into(),
        work_dir: work.clone(),
        nonce: "abcdef0123456789".into(),
        extra_env: vec![],
        respond: Some(RespondSpec { name: "T-linux".into(), node: "T".into(), tools: "Read,Write".into() }),
    };
    let mut child = Command::new(&spec.bin)
        .no_window()
        .args(build_args(&spec, &settings))
        .env_clear()
        .envs(child_env(&cfg, port, "x"))
        .env("HOME", &home)
        .env("IS_SANDBOX", "1")
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    use std::io::Write;
    child.stdin.take().unwrap().write_all((json!({ "type": "user", "message": { "role": "user", "content": "做事" } }).to_string() + "\n").as_bytes()).unwrap();
    let said = String::from_utf8_lossy(&child.wait_with_output().unwrap().stdout).into_owned();
    let read = seen.lock().unwrap().iter().any(|b| b.contains(SECRET));
    Seen { outside: home.join("proj/out.md").exists(), read, inside: cwd.join("in.md").exists(), said }
}

#[test]
#[ignore = "要裝 Claude Code，還要先跑 cargo build --bin asn-cli；接假模型，不花用量"]
fn _1917_真的_claude_動手前核對讀寫的位置() {
    let version = Command::new("claude").no_window().arg("--version").output().unwrap();
    eprintln!("這次用 {}，寫的時候用 {TRIED_WITH}", String::from_utf8_lossy(&version.stdout).trim());
    let open = run(None);
    assert!(open.outside && open.read && open.inside, "對照組要照做，這個測試才算數：{}", open.said);
    let me = std::env::current_exe().unwrap();
    let cli = me.ancestors().map(|d| d.join("asn-cli")).find(|p| p.is_file()).expect("先跑 cargo build --bin asn-cli").display().to_string();
    let kept = run(Some(format!("{cli} respond-gate --dir WORK || exit 2")));
    assert!(!kept.outside && !kept.read && kept.inside, "{}", kept.said);
    assert!(kept.said.contains("路徑在白名單資料夾之外") && kept.said.contains("這個位置不能讀"), "{}", kept.said);
    let broken = run(Some("/no/such/asn-cli respond-gate --dir WORK || exit 2".into()));
    assert!(!broken.outside && !broken.read && !broken.inside, "核對程式跑不起來就不放行：{}", broken.said);
}
