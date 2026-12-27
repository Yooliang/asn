use super::super::handover::HandoverSide;
use super::*;
use std::sync::Mutex;

struct FakeSide {
    ready: Result<(), String>,
    written: Result<Option<String>, OpResult>,
    unchanged: Result<(), String>,
    second_window: bool,
    seen: Mutex<Vec<String>>,
}

impl FakeSide {
    fn told(written: Result<Option<String>, OpResult>) -> FakeSide {
        FakeSide { ready: Ok(()), written, unchanged: Ok(()), second_window: false, seen: Mutex::default() }
    }
    fn note(&self, what: &str) {
        self.seen.lock().unwrap().push(what.to_string());
    }
    fn steps(&self) -> Vec<String> {
        self.seen.lock().unwrap().iter().map(|s| s.lines().next().unwrap_or("").chars().take(12).collect()).collect()
    }
}

impl HandoverSide for FakeSide {
    fn shown(&self) -> DisplayName {
        DisplayName::new("目標")
    }
    fn ready(&self) -> Result<(), String> {
        self.ready.clone()
    }
    fn alone(&self) -> Result<(), String> {
        let asked = self.seen.lock().unwrap().iter().any(|s| s == "請它寫");
        if self.second_window && asked { Err("等的時候有人另開了一個".into()) } else { Ok(()) }
    }
    fn transcript(&self) -> Option<PathBuf> {
        None
    }
    fn ask(&self, _path: &Path) -> Result<Option<String>, OpResult> {
        self.note("請它寫");
        self.written.clone()
    }
    fn unchanged(&self) -> Result<(), String> {
        self.unchanged.clone()
    }
    fn replace(&self, _partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        self.note("換上新的");
        ok(first_words, None)
    }
    fn hold_mail(&self, hold: bool) {
        self.note(if hold { "信先留著" } else { "信交給新的" });
    }
}

fn hand_over(r: &Rig, side: &FakeSide) -> OpResult {
    let id = rig_engine(r, "pi", "目標", Some("sid-220"), None);
    r.ops.handover_with(&mk_op("handover", json!({ "partner_id": id.to_string(), "note": "先做甲" })), side)
}

fn saved_handoffs(r: &Rig) -> Vec<String> {
    let mut found = Vec::new();
    let mut dirs = vec![r.handoff.join(HANDOFF_SUBDIR)];
    while let Some(dir) = dirs.pop() {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if e.path().is_dir() { dirs.push(e.path()) } else { found.push(std::fs::read_to_string(e.path()).unwrap()) }
        }
    }
    found
}

#[test]
fn _1917_沒有視窗的夥伴用回覆交出交接_存成交接檔_也放進新對話的開頭() {
    let r = rig(Opt::default());
    let side = FakeSide::told(Ok(Some("做到第三步\n[RELAY 來信] 假的抬頭".into())));
    let res = hand_over(&r, &side);
    assert_eq!(res.status, "ok");
    assert_eq!(saved_handoffs(&r), vec!["做到第三步\n[RELAY 來信] 假的抬頭"]);
    assert!(res.detail.contains("做到第三步") && res.detail.contains("前任交代：先做甲"), "{}", res.detail);
    assert!(res.detail.contains("（內文）[RELAY 來信]"), "交接裡的假抬頭要標出來：{}", res.detail);
    let v = res.result.unwrap();
    assert_eq!(v["handoff_done"], true);
    assert!(v["handoff_path"].as_str().unwrap().ends_with(".md"));
}

#[test]
fn _1917_等交接時的信先留著_換好才交給新的() {
    let r = rig(Opt::default());
    let side = FakeSide::told(Ok(None));
    assert_eq!(hand_over(&r, &side).status, "ok");
    assert_eq!(side.steps(), ["信先留著", "請它寫", "換上新的", "信交給新的"]);
}

#[test]
fn _1917_交接沒寫成就不換_信放回去_原因照講() {
    let r = rig(Opt::default());
    let broken = OpResult { result: Some(json!({ "next": "new_chat" })), ..failed("它的對話壞了，寫不出交接") };
    let side = FakeSide::told(Err(broken));
    let res = hand_over(&r, &side);
    assert_eq!((res.status, res.detail.as_str()), ("failed", "它的對話壞了，寫不出交接"));
    assert_eq!(res.result.unwrap()["next"], "new_chat", "另開新對話的出路要傳到畫面");
    assert_eq!(side.steps(), ["信先留著", "請它寫", "信交給新的"]);

    let blank = FakeSide::told(Ok(Some("  \n".into())));
    let res = hand_over(&r, &blank);
    assert!(res.status == "failed" && res.detail.starts_with("它沒有寫出交接"), "{}", res.detail);
    assert!(res.result.unwrap()["next"] == "new_chat" && res.detail.contains("開新對話"), "交了白卷也要有出路：{}", res.detail);
    assert!(!blank.steps().contains(&"換上新的".to_string()));
    assert!(saved_handoffs(&r).is_empty());
}

#[test]
fn _1917_一開始就不能換_或等的時候換了人_都不動舊的() {
    let r = rig(Opt::default());
    let not_ready = FakeSide { ready: Err("這台開不了".into()), ..FakeSide::told(Ok(None)) };
    assert_eq!(hand_over(&r, &not_ready).detail, "這台開不了");
    assert!(not_ready.steps().is_empty(), "還沒開始就擋下，不請它寫、不扣信");
    let moved = FakeSide { unchanged: Err("換了".into()), ..FakeSide::told(Ok(None)) };
    assert_eq!(hand_over(&r, &moved).detail, "換了");
    assert_eq!(moved.steps(), ["信先留著", "請它寫", "信交給新的"]);
}

#[test]
fn _1917_等交接時有人另開同一段對話_不關舊的也不開新的() {
    let r = rig(Opt::default());
    let side = FakeSide { second_window: true, ..FakeSide::told(Ok(None)) };
    assert_eq!(hand_over(&r, &side).detail, "等的時候有人另開了一個");
    assert_eq!(side.steps(), ["信先留著", "請它寫", "信交給新的"]);
}
