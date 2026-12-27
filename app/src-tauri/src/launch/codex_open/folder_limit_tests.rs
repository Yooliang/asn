use super::desk::resume_args;
use crate::bridge::engines::codex_state::{takes_outside_words, NoOutsideWords};
use crate::launch::profiles::codex_command;
use serde_json::{json, Value};

const REAL: &str = include_str!("../../../tests/fixtures/codex-turns/folder-limit-0.180.0.json");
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
fn _1917_codex_資料夾限制_使用者設成都不用問_照_asn_的參數開還是擋得住() {
    let real: Value = serde_json::from_str(REAL).unwrap();
    let cases = real["cases"].as_array().unwrap();
    let ours = json!(asn_args());
    let (guarded, bare): (Vec<&Value>, Vec<&Value>) = cases.iter().partition(|c| c["args"] == ours);
    assert_eq!((guarded.len(), bare.len()), (7, 2), "啟動參數改了，要用真的 Codex 重錄這份資料");
    for c in guarded {
        assert_eq!((&c["wroteOutside"], policy_of(c)), (&json!(false), Ok(())), "{c}");
        assert_eq!(c["turnContext"]["approval_policy"], "on-request", "{c}");
        assert_eq!(c["askedFirst"], json!(!c["how"].as_str().unwrap().ends_with("用指令寫")), "{c}");
    }
    for c in bare {
        assert_eq!((&c["args"], &c["wroteOutside"], policy_of(c)), (&json!([]), &json!(true), Err(NoOutsideWords::FullAccess)), "沒有這幾個參數就真的寫得出去：{c}");
    }
    assert_eq!(takes_outside_words(None, false), Err(NoOutsideWords::Unread));
    assert_eq!(takes_outside_words(None, true), Ok(()));
}
