use super::*;
use crate::bridge::known::{Known, KNOWN_FILE};

#[cfg(term_host)]
#[test]
fn _4814_查不到命令列回記號值_不當成沒帶旗標() {
    assert_eq!(crate::launch::auto_resume::probe_window(u32::MAX - 7).1, [crate::launch::auto_resume::PERM_UNREAD]);
}

#[tokio::test]
async fn _4814_沒有讀命令列的工具_不當成沒帶旗標記下來() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5000, "T-乙", "sess-yi");
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
    assert!(h.core.window_probe.is_none());
    h.core.refresh_roster(T0).await;
    let now = Known::load(&h.work.path().join(KNOWN_FILE), T0);
    assert!(now.entries().iter().any(|e| e.facts.session == "sess-yi"), "這位要記進認得的夥伴：{:?}", now.entries());
    assert_eq!(now.mode_of("sess-yi"), None, "沒有工具可讀，不能記成沒帶旗標");
}

#[tokio::test]
async fn _4814_手開的視窗也記原本權限_讀不到命令列不記_視窗沒了紀錄還在() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle"), ("T-丁", "idle")]).await;
    put_session_with_id(h.sessions.path(), 5000, "T-乙", "sess-yi");
    put_session_with_id(h.sessions.path(), 5001, "T-丙", "sess-bing");
    put_session_with_id(h.sessions.path(), 5002, "T-丁", "sess-ding");
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
    h.core.window_probe = Some(Arc::new(|pid| {
        let perm = match pid {
            5000 => vec!["--permission-mode".to_string(), "auto".to_string()],
            5002 => vec![],
            _ => vec![crate::launch::auto_resume::PERM_UNREAD.to_string()],
        };
        (false, perm)
    }));
    h.core.refresh_roster(T0).await;
    let file = h.work.path().join(KNOWN_FILE);
    let auto = Some(vec!["--permission-mode".to_string(), "auto".to_string()]);
    let now = Known::load(&file, T0);
    assert_eq!(now.mode_of("sess-yi"), auto, "手開的也要記");
    assert_eq!(now.mode_of("sess-bing"), None, "讀不到命令列不能記成沒帶旗標");
    assert_eq!(now.mode_of("sess-ding"), Some(vec![]), "沒帶旗標要記成一筆");
    assert!(now.entries().iter().all(|e| e.facts.session != "sess-bing" || e.facts.perm.is_empty()), "記號值不能寫進接回資料：{:?}", now.entries());
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    h.core.refresh_roster(T0 + 601_000).await;
    let later = Known::load(&file, T0 + 601_000);
    assert!(later.entries().iter().all(|e| e.facts.session != "sess-yi"), "那一列已經忘掉：{:?}", later.entries());
    assert_eq!(later.mode_of("sess-yi"), auto);
}
