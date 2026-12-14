//! #2898：`rewrite_args_fresh_session`——換班開新對話時事先指定對話編號。結果只有一個新的 `--session-id`，
//! 舊命令列的 --session-id／--resume／-r／--continue／-c／--fork-session（含等號寫法）全部清乾淨；位置就是 `--resume` 原本插的地方。
//! 還原驗證：清理段不清舊的 `--resume` → 第一支紅。
use super::*;

const NEW: &str = "11111111-2222-4333-8444-555555555555";

fn ids(out: &[String]) -> Vec<&String> {
    out.iter().enumerate().filter(|(_, a)| *a == "--session-id").map(|(i, _)| &out[i + 1]).collect()
}

#[test]
fn 新對話編號_各種舊旗標組合_結果只有一個新的_session_id() {
    let cases: Vec<Vec<&str>> = vec![
        vec!["claude.exe"],
        vec!["claude.exe", "--session-id", "old"],
        vec!["claude.exe", "--session-id=old", "--resume=x"],
        vec!["claude.exe", "--resume", "x", "--continue", "-c", "--fork-session"],
        vec!["claude.exe", "-r", "x", "--session-id", "old", "-c", "--verbose"],
        vec!["claude.exe", "-r", "--verbose"],
    ];
    for input in cases {
        let out = rewrite_args_fresh_session(&v(&input), NEW, "甲", Some("sonnet"), None);
        assert_eq!(ids(&out), vec![NEW], "輸入：{input:?} → {out:?}");
        assert!(!out.iter().any(|a| matches!(a.as_str(), "--resume" | "-r" | "--continue" | "-c" | "--fork-session" | "x" | "old") || a.starts_with("--resume=") || a.starts_with("--session-id=")), "{out:?}");
        assert_eq!(&out[..5], &v(&["claude.exe", "-n", "甲", "--session-id", NEW])[..], "位置在 -n 之後、--model 之前：{out:?}");
    }
    // 其餘參數與第一句話照舊
    let out = rewrite_args_fresh_session(&v(&["claude.exe", "--dangerously-skip-permissions", "--resume", "x", "--", "舊話"]), NEW, "甲", None, Some("接班"));
    assert_eq!(out, v(&["claude.exe", "-n", "甲", "--session-id", NEW, "--dangerously-skip-permissions", "--", "接班"]));
}

#[test]
fn 新對話編號_既有的接續與不接續寫法行為不變() {
    assert_eq!(rewrite_args_opts(&v(&["claude.exe", "--session-id", "old"]), Some("sid"), "甲", None, None), v(&["claude.exe", "-n", "甲", "--resume", "sid"]));
    assert_eq!(rewrite_args_opts(&v(&["claude.exe", "--session-id", "old", "--resume", "x"]), None, "甲", None, None), v(&["claude.exe", "-n", "甲"]));
}
