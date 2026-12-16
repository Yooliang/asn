use super::*;

use std::time::Duration;

const SID: &str = "sid-4216";

fn settings(r: &Rig) -> std::path::PathBuf {
    r.sessions.parent().unwrap().join("settings.json")
}

fn model_of(file: &std::path::Path) -> Value {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    v["model"].clone()
}

fn kept_of(r: &Rig, file: &std::path::Path) -> super::mod_ops::KeptDefaultModel {
    super::mod_ops::keep_default_model(&crate::claude_dirs::Dirs::from(vec![file.to_path_buf()]), &r.log)
}

fn status_path(r: &Rig) -> std::path::PathBuf {
    r.status.join(format!("{SID}.json"))
}

fn watch(r: &Rig, kept: super::mod_ops::KeptDefaultModel, max_ms: u64) -> std::thread::JoinHandle<()> {
    let (status, log) = (status_path(r), r.log.clone());
    std::thread::spawn(move || super::mod_ops::restore_when_late_result(status, SID.into(), "late-1".into(), kept, log, Duration::from_millis(10), Duration::from_millis(max_ms)))
}

#[test]
fn _4216_逾時後外掛才回報_整台預設模型再還原一次() {
    let r = rig(Opt::default());
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle" }));
    let kept = kept_of(&r, &file);
    let handle = watch(&r, kept, 5000);
    std::fs::write(&file, json!({ "model": "haiku" }).to_string()).unwrap();
    std::fs::write(status_path(&r), json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": "late-1", "ok": true, "detail": "（橋已放棄等待）已切換" } }).to_string()).unwrap();
    handle.join().unwrap();
    assert_eq!(model_of(&file), "sonnet");
    assert!(r.log.has("等不到回報之後外掛才回報"), "{:?}", r.log.recent());
}

#[test]
fn _4216_外掛一直沒回報_不動本人這段時間自己改的預設模型() {
    let r = rig(Opt::default());
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle" }));
    let kept = kept_of(&r, &file);
    let handle = watch(&r, kept, 300);
    std::fs::write(&file, json!({ "model": "opus" }).to_string()).unwrap();
    handle.join().unwrap();
    assert_eq!(model_of(&file), "opus");
}

#[test]
fn _4216_別的指令的回報_或視窗已結束_不還原也不空等() {
    let r = rig(Opt::default());
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": "other", "ok": true, "detail": "x" } }));
    let kept = kept_of(&r, &file);
    let handle = watch(&r, kept.clone(), 300);
    std::fs::write(&file, json!({ "model": "opus" }).to_string()).unwrap();
    handle.join().unwrap();
    assert_eq!(model_of(&file), "opus");
    let handle = watch(&r, kept, 60_000);
    std::fs::remove_file(status_path(&r)).unwrap();
    let waited = std::time::Instant::now();
    handle.join().unwrap();
    assert!(waited.elapsed() < Duration::from_secs(10), "視窗已結束要馬上收工，不能等滿時限");
    assert_eq!(model_of(&file), "opus");
}

#[test]
fn _4216_切模型等逾時_之後本人才按確認改了預設_外掛一回報就改回() {
    let r = rig(Opt { mod_wait: 1000, mod_probe: PROBE_NEVER, ..Opt::default() });
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW - 10, "state": "idle", "plugin": "asn@0.3.20", "turnId": "t1" }));
    let target = switch::Target { pid: 220, session_id: SID.into(), name: "夥伴".into(), cwd: r.work.to_string_lossy().into_owned(), status: Some("idle".into()), args: vec![] };
    let v = r.ops.model_via_plugin(&target, "haiku").expect("有外掛");
    assert_eq!(v["ok"], false, "{v}");
    std::fs::write(&file, json!({ "model": "haiku" }).to_string()).unwrap();
    std::fs::write(status_path(&r), json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": format!("local-model-220-{NOW}"), "ok": true, "detail": "（橋已放棄等待）已切換" } }).to_string()).unwrap();
    let waited = std::time::Instant::now();
    while model_of(&file) != "sonnet" && waited.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(model_of(&file), "sonnet");
}

#[test]
fn _4216_外掛說本人沒有切換_不動預設模型_說無法確認才還原() {
    let r = rig(Opt::default());
    let file = settings(&r);
    for (detail, restored) in [
        ("（橋已放棄等待）沒有切換模型：Kept model as Sonnet", false),
        ("（橋已放棄等待）沒有切換模型（目前還是 claude-sonnet-5-5）", false),
        ("（橋已放棄等待）無法確認有沒有切換模型", true),
        ("沒有切換模型：Claude 回覆裡剛好有無法確認這幾個字", true),
    ] {
        std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
        r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle" }));
        let kept = kept_of(&r, &file);
        let handle = watch(&r, kept, 5000);
        std::fs::write(&file, json!({ "model": "opus" }).to_string()).unwrap();
        std::fs::write(status_path(&r), json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": "late-1", "ok": false, "detail": detail } }).to_string()).unwrap();
        handle.join().unwrap();
        assert_eq!(model_of(&file), if restored { "sonnet" } else { "opus" }, "{detail}");
    }
}

fn command_rig() -> Rig {
    let r = rig(Opt { status: "busy", mod_wait: 30, ..Opt::default() });
    with_mod(&r);
    r
}

fn waited_for(file: &std::path::Path, want: &str) {
    let waited = std::time::Instant::now();
    while model_of(file) != want && waited.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn _4216_信件打_model_加參數_逾時後本人才按確認_外掛一回報就改回() {
    let r = command_rig();
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    let (good, _) = r.ops.command_blocking(&job_for_220(&r, "model", "haiku"), "sid-220");
    assert!(!good);
    std::fs::write(&file, json!({ "model": "haiku" }).to_string()).unwrap();
    std::fs::write(r.status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "mail-1", "ok": true, "detail": "（橋已放棄等待）已切換" } }).to_string()).unwrap();
    waited_for(&file, "sonnet");
    assert_eq!(model_of(&file), "sonnet");
    assert!(r.log.has("等不到回報之後外掛才回報"), "{:?}", r.log.recent());
}

#[test]
fn _4216_信件打_model_加參數_時限內切成_整台預設模型也改回() {
    let r = rig(Opt { status: "busy", mod_wait: 1000, ..Opt::default() });
    with_mod(&r);
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    let (status, written, file2) = (r.status.clone(), Arc::new(AtomicUsize::new(0)), file.clone());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if written.fetch_add(1, Ordering::SeqCst) == 0 {
            std::fs::write(&file2, json!({ "model": "haiku" }).to_string()).unwrap();
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "mail-1", "ok": true, "detail": "已切換" } }).to_string()).unwrap();
        }
    }));
    let (good, _) = r.ops.command_blocking(&job_for_220(&r, "model", "haiku"), "sid-220");
    assert!(good);
    assert_eq!(model_of(&file), "sonnet");
}

#[test]
fn _4216_信件打_model_沒帶參數或別的指令_不碰整台預設模型() {
    let r = command_rig();
    let file = settings(&r);
    std::fs::write(&file, json!({ "model": "sonnet" }).to_string()).unwrap();
    for (cmd, args) in [("model", ""), ("compact", "")] {
        let _ = r.ops.command_blocking(&job_for_220(&r, cmd, args), "sid-220");
    }
    std::fs::write(&file, json!({ "model": "opus" }).to_string()).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(model_of(&file), "opus");
}
