use super::*;

const SID: &str = "01a2c97a-6a1f-7cd1-a0fa-7c45b4f02137";
const REAL: &str = include_str!("../../../tests/fixtures/grok-events/1.0.116.jsonl");

fn upto(n: usize) -> String {
    REAL.lines().take(n).map(|l| format!("{l}\n")).collect()
}

#[test]
fn _6515_真的_grok_寫下的每一步_回覆中與跑工具是在做事_停在核准是等人_結束與取消是閒著() {
    let kind = |l: &str| serde_json::from_str::<Value>(l).unwrap()["type"].as_str().unwrap().to_string();
    let mut seen = std::collections::BTreeSet::new();
    for (i, line) in REAL.lines().enumerate() {
        let want = match kind(line).as_str() {
            "turn_ended" => Doing::Nothing,
            "permission_requested" => Doing::Asking,
            _ => Doing::Working,
        };
        assert_eq!(judge(&upto(i + 1), false), want, "第 {} 筆：{line}", i + 1);
        seen.insert(kind(line));
    }
    for must in ["turn_started", "phase_changed", "tool_started", "permission_requested", "permission_resolved", "turn_ended"] {
        assert!(seen.contains(must), "樣本要有 {must}");
    }
}

#[test]
fn _6515_還沒講過話_最後一行只寫到一半_結束之後多了不認得的紀錄_都不誤判() {
    assert_eq!(judge("", false), Doing::Nothing);
    let ended = upto(REAL.lines().count());
    assert_eq!(judge(&format!("{ended}{{\"ts\":\"2026\",\"type\":\"session_saved\"}}\n"), false), Doing::Nothing);
    assert_eq!(judge(&format!("{ended}{{\"ts\":\"2026-12-31T00:2"), false), Doing::Nothing);
    assert_eq!(judge("{\"type\":\"phase_changed\"}\n", true), Doing::Working, "這一輪太長，開頭在讀到的範圍之前");
    assert_eq!(judge("{\"type\":\"phase_changed\"}\n", false), Doing::Nothing);
}

#[test]
fn _6515_從對話資料夾讀_很長的紀錄只看尾巴_沒有紀錄檔當成看不出來() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join("sessions").join("%2Fwork").join(SID);
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(doing(d.path(), SID), Doing::Nothing);
    let step = "{\"type\":\"phase_changed\",\"phase\":\"streaming_text\"}\n";
    std::fs::write(dir.join("events.jsonl"), format!("{{\"type\":\"turn_started\"}}\n{}", step.repeat(4000))).unwrap();
    assert_eq!(doing(d.path(), SID), Doing::Working);
    std::fs::write(dir.join("events.jsonl"), format!("{}{{\"type\":\"turn_ended\"}}\n", step.repeat(4000))).unwrap();
    assert_eq!(doing(d.path(), SID), Doing::Nothing);
    assert_eq!(doing(d.path(), "../../etc"), Doing::Nothing);
}
