use super::{Outcome, MARKER_FILE, PLUGIN_ID};
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn listed(config_dir: Option<&Path>) -> Option<bool> {
    let text = std::fs::read_to_string(config_dir?.join("plugins").join("installed_plugins.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    Some(v.get("plugins")?.as_object()?.contains_key(PLUGIN_ID))
}

pub(super) fn settle(out: Outcome, listed: Option<bool>) -> Outcome {
    match (&out, listed) {
        (Outcome::Installed(_), Some(false)) => Outcome::Uninstalled,
        _ => out,
    }
}

pub(super) fn seen(report: Option<Value>, listed: Option<bool>) -> Option<Value> {
    let state = report.as_ref().and_then(|r| r.get("state")).and_then(Value::as_str);
    match (state, listed) {
        (Some("installed"), Some(false)) => Some(json!({ "state": "removed" })),
        (Some("removed"), Some(true)) => Some(json!({ "state": "installed" })),
        _ => report,
    }
}

pub(super) fn forget_marker(data_dir: &Path) {
    match std::fs::remove_file(crate::own_data::shared(data_dir).join(MARKER_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => elog!("[claude-mod] 清標記檔失敗：{e}"),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(body: Option<&str>) -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        if let Some(b) = body {
            std::fs::create_dir_all(t.path().join("plugins")).unwrap();
            std::fs::write(t.path().join("plugins").join("installed_plugins.json"), b).unwrap();
        }
        t
    }

    #[test]
    fn _7931_看claude自己的清單_在不在都答得出來_讀不到就說不知道() {
        let with = config(Some(r#"{"version":2,"plugins":{"asn@asn":[{"scope":"user"}],"x@y":[]}}"#));
        let without = config(Some(r#"{"version":2,"plugins":{}}"#));
        assert_eq!(listed(Some(with.path())), Some(true));
        assert_eq!(listed(Some(without.path())), Some(false));
        assert_eq!(listed(Some(config(None).path())), None, "沒有這個檔");
        assert_eq!(listed(Some(config(Some("{壞掉")).path())), None, "檔案壞掉");
        assert_eq!(listed(Some(config(Some(r#"{"version":9}"#)).path())), None, "認不得的格式");
        assert_eq!(listed(None), None, "設定資料夾寫了不只一個");
    }

    #[test]
    fn _7931_裝過但被移除_說已移除_不知道就照舊() {
        let ok = || Outcome::Installed("1.2.3".into());
        assert_eq!(settle(ok(), Some(false)), Outcome::Uninstalled);
        assert_eq!(settle(ok(), Some(true)), ok());
        assert_eq!(settle(ok(), None), ok());
        assert_eq!(settle(Outcome::NoClaude, Some(false)), Outcome::NoClaude);
    }

    #[test]
    fn _7931_打開設定頁那一刻再看一次_兩個方向都跟得上() {
        let installed = || Some(json!({ "state": "installed", "version": "1.2.3" }));
        assert_eq!(seen(installed(), Some(false)), Some(json!({ "state": "removed" })));
        assert_eq!(seen(installed(), Some(true)), installed());
        assert_eq!(seen(installed(), None), installed());
        assert_eq!(seen(Some(json!({ "state": "removed" })), Some(true)), Some(json!({ "state": "installed" })));
        assert_eq!(seen(Some(json!({ "state": "checking" })), Some(false)), Some(json!({ "state": "checking" })));
        assert_eq!(seen(None, Some(false)), None);
    }
}
