use super::*;
#[cfg(feature = "gui")]
use crate::cli::testsupport::{Fake, Resp};
use std::sync::Arc;

#[test]
fn 接了記錄去處就只交給它_沒接才走_elog_同一行不寫兩次() {
    let relay = || Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into());
    let (r, got) = (relay(), Arc::new(Mutex::new(Vec::new())));
    let to = got.clone();
    r.set_log_sink(Arc::new(move |l: &str| to.lock().unwrap().push(l.to_string())));
    let (_, by_elog) = crate::elog::capture(|| r.log_server_error("inbox", 503, 1, "{}"));
    assert_eq!(*got.lock().unwrap(), [server_error_line("inbox", 503, 1, "{}")]);
    assert_eq!(by_elog, Vec::<String>::new());
    let bare = relay();
    let (_, by_elog) = crate::elog::capture(|| bare.log_server_error("inbox", 503, 1, "{}"));
    assert_eq!(by_elog.len(), 1, "{by_elog:?}");
}

#[test]
fn 守門_電腦和手機都接上記錄檔_不分平台() {
    let code = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("lib.rs"));
    let at = code.find("r.set_log_sink(ui_log::relay_logger(work_dir.clone()))").expect("有接上記錄檔");
    let open = code[..at].rfind("if let Some(r) = &relay_obj {").expect("在有連線的那一段");
    let from = code[..open].trim_end().rfind('\n').expect("前一行");
    let near = &code[from..at];
    assert!(!near.contains("cfg(") && !near.contains("cfg!("), "手機也要接：{near}");
}

#[cfg(feature = "gui")]
#[tokio::test]
async fn 後台回5xx_記錄檔真的多一行_長字串遮掉() {
    let token = "a1B2".repeat(12);
    let body = format!("busy {token} {}尾巴不該出現", "字".repeat(250));
    let backend = Fake::start(move |_, _| Resp { status: 503, ctype: "text/plain", body: body.clone().into_bytes() });
    let dir = tempfile::tempdir().unwrap();
    let r = Relay::new(backend.url(), "SECRETKEY".into(), "n".into(), "w".into());
    r.set_log_sink(crate::ui_log::relay_logger(dir.path().to_path_buf()));
    assert!(r.api("ack", Some(json!({"ids": []}))).await.is_err());
    r.log_line("asn_presence recovered: back to normal interval");
    let text = std::fs::read_to_string(crate::ui_log::path(dir.path())).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 2, "{text}");
    assert!(lines[0].starts_with("20") && lines[0].contains(" info [ASN] relay ack HTTP 503（第 1 次）") && lines[0].contains("busy "), "{text}");
    assert!(lines[1].ends_with(" info [ASN] asn_presence recovered: back to normal interval"), "{text}");
    for hidden in [token.as_str(), "SECRETKEY", "尾巴"] {
        assert!(!text.contains(hidden), "{text}");
    }
}
