use super::desk::Place;
use crate::bridge::engines::codex_state::{first_row, held_since_ms, locked_thread_ids, rollout_of, turn_going};
use crate::launch::subagents::Running;
use serde_json::Value;
use std::path::Path;

fn helper_of(home: &Path, root: &str, id: &str) -> Option<Running> {
    let rollout = rollout_of(home, id)?;
    let meta = first_row(&rollout)?["payload"].take();
    let text = |k: &str| meta.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    if text("session_id") != root || meta.pointer("/source/subagent").is_none() || !turn_going(&rollout) {
        return None;
    }
    let path = text("agent_path");
    Some(Running { id: id.to_string(), description: path.strip_prefix("/root/").unwrap_or(&path).to_string(), kind: text("agent_role") })
}

fn running_in(home: &Path, exists_only: bool, root: &str) -> Option<Vec<Running>> {
    held_since_ms(home, root, exists_only)?;
    let mut ids: Vec<String> = locked_thread_ids(home, exists_only).into_iter().filter(|id| id != root).collect();
    ids.sort_unstable();
    Some(ids.iter().filter_map(|id| helper_of(home, root, id)).collect())
}

pub(crate) fn running(root: &str) -> Option<Vec<Running>> {
    let at = Place::here();
    running_in(&at.home, at.exists_only, root)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = "01a2b607-635e-7c83-8606-f3b6568a05c3";
    const HELPER: &str = "01a2b64d-5a44-7ee2-805f-401cae594a4d";
    const REAL: &str = include_str!("../../../tests/fixtures/codex-rollouts/subagent-0.180.0.jsonl");

    fn going() -> String {
        REAL.lines().take(2).map(|l| format!("{l}\n")).collect()
    }

    fn home_with(text: &str) -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let (locks, day) = (d.path().join("thread-writer-locks"), d.path().join("sessions/2026/12/27"));
        std::fs::create_dir_all(&locks).unwrap();
        std::fs::create_dir_all(&day).unwrap();
        for id in [ROOT, HELPER] {
            std::fs::write(locks.join(format!("{id}.lock")), "").unwrap();
        }
        std::fs::write(day.join(format!("rollout-2026-12-27T05-44-27-{ROOT}.jsonl")), "{\"type\":\"session_meta\",\"payload\":{\"source\":\"vscode\"}}\n").unwrap();
        std::fs::write(day.join(format!("rollout-2026-12-27T07-00-52-{HELPER}.jsonl")), text).unwrap();
        d
    }

    #[test]
    fn _1917_codex_子代理_真的對話檔看得出是誰派的_做什麼_做完就不列() {
        let d = home_with(&going());
        let got = running_in(d.path(), true, ROOT).unwrap();
        assert_eq!(got, [Running { id: HELPER.into(), description: "check_login".into(), kind: String::new() }]);
        assert_eq!(running_in(home_with(REAL).path(), true, ROOT).unwrap(), []);
    }

    #[test]
    fn _1917_codex_子代理_別人派的不算_視窗關了回不明() {
        let other = home_with(&going().replace(ROOT, "01a2b607-0000-7c83-8606-f3b6568a05c3"));
        assert_eq!(running_in(other.path(), true, ROOT).unwrap(), []);
        let d = home_with(&going());
        std::fs::remove_file(d.path().join("thread-writer-locks").join(format!("{ROOT}.lock"))).unwrap();
        assert_eq!(running_in(d.path(), true, ROOT), None);
        std::fs::write(d.path().join("thread-writer-locks").join(format!("{ROOT}.lock")), "").unwrap();
        std::fs::remove_file(d.path().join("thread-writer-locks").join(format!("{HELPER}.lock"))).unwrap();
        assert_eq!(running_in(d.path(), true, ROOT).unwrap(), [], "它的對話沒人開著，不算在做");
    }
}
