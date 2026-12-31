use super::*;
use crate::bridge::engines::Engine;

pub(super) type Lines = Arc<std::sync::Mutex<Vec<String>>>;

pub(super) fn engine(d: &Path, extra: &[(&str, &str)]) -> (Cx, engines::codex::CodexEngine, Lines) {
    engine_of(d, codex_fx(d, threads(), &OPEN, true, false, extra))
}

fn engine_of(d: &Path, cx: Cx) -> (Cx, engines::codex::CodexEngine, Lines) {
    let lines: Lines = Default::default();
    let (seen, (events, _)) = (lines.clone(), tokio::sync::mpsc::unbounded_channel());
    let ctx = EngineCtx { log: Arc::new(move |l| seen.lock().unwrap().push(l.to_string())), work_dir: d.to_path_buf(), home: d.to_path_buf(), agents_file: d.join("a.json"), env: Arc::new(cx.env.clone()), events, notify: Arc::new(|_| {}), pids: PidBook::new(d), data_dir: None, handoff_dir: None };
    (cx, engines::codex::CodexEngine::new(ctx), lines)
}

fn versions(cx: &Cx) -> usize {
    cx.calls().iter().filter(|c| c["cmd"] == "version").count()
}

async fn again(e: &engines::codex::CodexEngine) {
    e.probe_retry_at(0).await;
    e.probe().await;
}

#[tokio::test]
async fn codex_查版本第一次失敗_隔一段時間再試就可用_版本太舊才結案_8734() {
    let d = tempfile::tempdir().unwrap();
    let marker = d.path().join("version-failed-once");
    let (cx, e, lines) = engine(d.path(), &[("FAKE_CODEX_VERSION_FAIL_ONCE", marker.to_str().unwrap())]);
    e.probe().await;
    assert!(!e.usable(), "第一次執行失敗還不能用");
    e.probe().await;
    assert_eq!(versions(&cx), 1, "還沒到重試時間不重跑");
    again(&e).await;
    assert!(e.usable(), "重試成功就可用，不必重開 ASN");
    again(&e).await;
    assert_eq!(versions(&cx), 2, "成功已結案，不重跑");
    let said = lines.lock().unwrap().clone();
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[0].contains("version probe boom") && said[1].contains("codex 0.154.0"), "{said:?}");

    let d2 = tempfile::tempdir().unwrap();
    let (cx2, e2, lines) = engine(d2.path(), &[("FAKE_CODEX_VERSION", "0.100.0")]);
    e2.probe().await;
    again(&e2).await;
    assert!(!e2.usable(), "確認版本太舊才停用");
    let said = lines.lock().unwrap().clone();
    assert_eq!((versions(&cx2), said.len()), (1, 1), "太舊已結案，不重跑");
    assert!(said[0].contains("Codex 引擎停用"), "{said:?}");
}

#[tokio::test]
async fn codex_沒裝或看不懂版本_照樣一直再試_同樣的原因只記一行_8734() {
    let d = tempfile::tempdir().unwrap();
    let gone = d.path().join("移除掉的-codex");
    let mut cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("IRORI_CODEX_BIN", gone.to_str().unwrap())]);
    cx.env.retain(|(k, _)| !k.ends_with("_CODEX_SCRIPT"));
    let (_, e, lines) = engine_of(d.path(), cx);
    for _ in 0..3 {
        again(&e).await;
    }
    let said = lines.lock().unwrap().clone();
    assert!(!e.usable() && said.len() == 1 && said[0].contains("找不到可用的 codex"), "{said:?}");

    let d2 = tempfile::tempdir().unwrap();
    let (cx, e, lines) = engine(d2.path(), &[("FAKE_CODEX_VERSION", "看不出版本")]);
    for _ in 0..3 {
        again(&e).await;
    }
    let said = lines.lock().unwrap().clone();
    assert_eq!((e.usable(), versions(&cx), said.len()), (false, 3, 1), "{said:?}");
}

#[tokio::test]
async fn codex_失敗的原因換了_再記一行_8734() {
    let d = tempfile::tempdir().unwrap();
    let marker = d.path().join("version-failed-once");
    let (_, e, lines) = engine(d.path(), &[("FAKE_CODEX_VERSION_FAIL_ONCE", marker.to_str().unwrap()), ("FAKE_CODEX_VERSION", "看不出版本")]);
    for _ in 0..3 {
        again(&e).await;
    }
    let said = lines.lock().unwrap().clone();
    assert!(said.len() == 2 && said[0].contains("version probe boom") && said[1].contains("看不懂"), "{said:?}");
}

#[tokio::test]
async fn codex_重開後查版本先失敗_恢復時接回重開前等回覆的信_不被新信蓋掉_8734() {
    let d = tempfile::tempdir().unwrap();
    let marker = d.path().join("version-failed-once");
    let (cx, e, _) = engine(d.path(), &[("FAKE_CODEX_VERSION_FAIL_ONCE", marker.to_str().unwrap()), ("FAKE_CODEX_TURN", "never")]);
    let file = d.path().join("codex-outstanding.json");
    std::fs::write(&file, json!([[uid(7), {"thread_id": CA, "name": "視窗甲", "t0": now()}]]).to_string()).unwrap();
    e.start();
    let mut n = 0;
    while versions(&cx) == 0 && n < 200 {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        n += 1;
    }
    e.probe().await;
    assert!(!e.usable());
    e.probe_retry_at(0).await;
    e.list().await.unwrap();
    e.deliver(&uid(8), "視窗甲", "新的一封").unwrap();
    n = 0;
    while !std::fs::read_to_string(&file).unwrap().contains(&uid(8)) && n < 200 {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        n += 1;
    }
    let kept = std::fs::read_to_string(&file).unwrap();
    e.stop();
    assert!(kept.contains(&uid(7)) && kept.contains(&uid(8)), "{kept}");
}

#[tokio::test]
async fn codex_查版本失敗後時鐘往回調_不等時鐘追上就再試_8734() {
    let d = tempfile::tempdir().unwrap();
    let (cx, e, _) = engine(d.path(), &[("FAKE_CODEX_VERSION", "看不出版本")]);
    e.probe().await;
    e.probe_retry_at(now() + 8 * 3_600_000).await;
    e.probe().await;
    assert_eq!(versions(&cx), 2);
}
