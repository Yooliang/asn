use super::engines_it::{eenv, worker};
use super::*;
use crate::bridge::engines::acp_admin::by_shown::ByShown;
use crate::bridge::engines::{self, EngineCtx, PidBook};

#[tokio::test]
async fn _3952_引擎啟動前先拿的管理入口_啟動後改名不再回工作者管理還沒啟動() {
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    crate::test_guard::isolate_launcher_file();
    std::fs::write(work.path().join("agents.json"), json!({ "workers": [worker("Gemini", "acp", json!({}))] }).to_string()).unwrap();
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let ctx = EngineCtx {
        log: Arc::new(|_| {}),
        work_dir: work.path().to_path_buf(),
        home: home.path().to_path_buf(),
        agents_file: work.path().join("agents.json"),
        env: Arc::new(eenv(&[])),
        events: tx,
        notify: Arc::new(|_| {}),
        pids: PidBook::new(work.path()),
        data_dir: None,
        handoff_dir: Some(work.path().join("handoff")),
    };
    let set = engines::build(&ctx, Some("acp")).expect("有載入的引擎");
    let admin = ByShown(set.acp_admin().expect("有載入 ACP 引擎"));
    assert_eq!(admin.rename("Gemini", "新名字").unwrap_err(), "背景夥伴的管理還沒啟動");
    set.start();
    let e = admin.rename("Gemini", "新名字").unwrap_err();
    assert_eq!(e, "還沒有對話，請先寄一封信給它", "啟動後入口可用，寫在設定檔的也能改名（#3951），只剩還沒有對話這一擋");
    set.stop();
}
