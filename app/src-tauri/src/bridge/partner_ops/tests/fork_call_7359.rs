use super::*;
use crate::launch::live_process::{cmdline_resumes, os_resumes, session_holders};

const TARGET_SID: &str = "sid-220";
const CALL_SID: &str = "1bfe122f-32dc-477a-bc6f-8628411c2c05";

fn call_cmd(from: &str) -> String {
    format!("claude.exe -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose --resume {from} --fork-session --tools Read,Grep,Glob --strict-mcp-config --name call-7f3a")
}

fn add_claude(r: &Rig, pid: u32, cmd: String) {
    let os = r.os();
    os.table.lock().unwrap().push(p(pid, 100, "claude.exe"));
    os.cmd.lock().unwrap().insert(pid, cmd);
    os.alive.lock().unwrap().insert(pid);
}

fn add_call(r: &Rig, pid: u32, from: &str) {
    add_claude(r, pid, call_cmd(from));
    let registered = json!({ "pid": pid, "sessionId": CALL_SID, "name": "call-7f3a", "status": "idle", "cwd": r.work.to_string_lossy(), "kind": "interactive", "entrypoint": "sdk-cli", "startedAt": NOW });
    std::fs::write(r.sessions.join(format!("{pid}.json")), registered.to_string()).unwrap();
}

#[test]
fn guard_7359_分身的命令列不算佔用原本的對話_參數順序與寫法都一樣() {
    for cmd in [
        call_cmd(SID),
        format!("claude --resume {SID} --fork-session"),
        format!("claude --fork-session --resume {SID}"),
        format!("claude --resume={SID} --fork-session"),
        format!("claude --fork-session -r {SID}"),
        format!(r#""C:\Program Files\Claude\claude.exe" -p --resume "{SID}" "--fork-session""#),
    ] {
        assert!(!cmdline_resumes(&cmd, SID), "{cmd}");
    }
}

#[test]
fn guard_7359_不是分身的照舊算佔用_分身自己的新對話也算() {
    assert!(cmdline_resumes(&format!("claude --resume {SID}"), SID));
    assert!(cmdline_resumes(&format!("claude -p --resume {SID}"), SID));
    assert!(cmdline_resumes(&format!(r#"claude.exe --resume {SID} --append-system-prompt "不要用 --fork-session 開分身""#), SID), "引號裡的說明文字不是參數");
    let own = format!("claude --resume {SID} --fork-session --session-id {CALL_SID}");
    assert!(cmdline_resumes(&own, CALL_SID));
    assert!(!cmdline_resumes(&own, SID));
}

#[test]
fn guard_7359_通話中原本的視窗關了_喚醒照常開() {
    let r = resume_rig(Opt::default());
    add_call(&r, 400, SID);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
    assert!(r.terminated().is_empty(), "不動分身");
}

#[test]
fn guard_7359_通話中照常交接() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    add_call(&r, 400, TARGET_SID);
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
    assert!(!r.terminated().contains(&400), "不動分身");
}

#[test]
fn guard_7359_通話中自動接回不會誤認已經開著() {
    let r = resume_rig(Opt::default());
    add_call(&r, 400, SID);
    let os = r.os();
    let sessions = crate::launch::console::read_sessions(&r.ops.dirs.sessions);
    assert!(!os_resumes(os, SID));
    assert!(!crate::launch::auto_resume::already_live(os, &sessions, SID));
    assert_eq!(session_holders(os, &os.processes(), &sessions, CALL_SID, None).len(), 0, "一次性程序不算互動視窗");
}

#[test]
fn guard_7359_分身和真的第二個視窗同時在_喚醒照舊擋下() {
    let r = resume_rig(Opt::default());
    add_call(&r, 400, SID);
    add_claude(&r, 401, format!("claude.exe --resume {SID}"));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(r.launched().is_empty(), "不能開窗");
}
