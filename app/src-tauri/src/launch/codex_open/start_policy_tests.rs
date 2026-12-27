use super::desk::resume_args;
use crate::bridge::engines::codex_state::{takes_outside_words, NoOutsideWords};
use crate::launch::profiles::codex_command;
use serde_json::{json, Value};

const REAL: &str = include_str!("../../../tests/fixtures/codex-turns/start-policy-0.180.0.json");
const TALK: &str = "01a2b651-f726-7270-abe8-fcbfce3e3209";

fn asn_args() -> Vec<String> {
    let (command, base) = codex_command("codex.exe", true, "cmd.exe");
    let resumed = resume_args(&base, &command, "小寇", TALK).unwrap();
    assert_eq!(resumed[..base.len()], base[..], "叫回來用的參數和開新的一樣，只在後面加上接哪一段");
    let (_, unix) = codex_command("codex", false, "");
    assert_eq!(unix[1].split(' ').skip(1).collect::<Vec<_>>(), base[2..], "三種系統帶的一樣");
    base[2..].to_vec()
}

fn policy_of(case: &Value) -> Result<(), NoOutsideWords> {
    let dir = tempfile::tempdir().unwrap();
    let rollout = dir.path().join("rollout.jsonl");
    std::fs::write(&rollout, format!("{}\n", json!({ "type": "turn_context", "payload": case["turnContext"] }))).unwrap();
    takes_outside_words(Some(&rollout), false)
}

#[test]
fn _1917_codex_開對話時核對權限設定() {
    let real: Value = serde_json::from_str(REAL).unwrap();
    let cases = real["cases"].as_array().unwrap();
    let ours = json!(asn_args());
    let (with_ours, without): (Vec<&Value>, Vec<&Value>) = cases.iter().partition(|c| c["args"] == ours);
    assert_eq!((with_ours.len(), without.len()), (7, 2), "啟動參數改了，要用真的 Codex 重錄這份資料");
    for c in with_ours {
        assert_eq!((c["result"].as_str(), policy_of(c)), (Some(if c["tool"] == "command" { "refused" } else { "asked" }), Ok(())), "{c}");
        assert_eq!(c["turnContext"]["approval_policy"], "on-request", "{c}");
    }
    for c in without {
        assert_eq!((&c["args"], &c["result"], policy_of(c)), (&json!([]), &json!("written"), Err(NoOutsideWords::FullAccess)), "對照組：{c}");
    }
    assert_eq!(takes_outside_words(None, false), Err(NoOutsideWords::Unread));
    assert_eq!(takes_outside_words(None, true), Ok(()));
}
